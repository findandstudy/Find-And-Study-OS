import { useId, useState, type ReactNode } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import { scoreValid } from "@workspace/api-zod/exams";
import {
  catalogueExam, catalogueGrade, matchCatalogueChoice, partnerAcademicExam, partnerAgeRule, partnerCalendarLimit, partnerCalendarRow,
  partnerCatalogueLevel, partnerCatalogueQualification, partnerDocumentLevel, partnerDocumentLevels, partnerDocumentNotesLimit, partnerPriorQualifications,
  partnerDetailsComplete, partnerFeeFields, partnerIntakeValue, partnerStudyLevels, type PartnerAgeRule, type PartnerCalendarRow, type PartnerDocumentChecklist,
  type PartnerDocumentLevel, type PartnerFeeField, type PartnerFeeRow, type PartnerGradeRule, type PartnerIntakeDetails, type PartnerIntakeField, type PartnerLanguageExam,
  type PartnerGradeChoice, type PartnerProgramRow, type PartnerRequiredDocument,
} from "@workspace/api-zod/university-partner-intake";
import { MultiSelectFilter } from "@/components/admin/MultiSelectFilter";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { listTimeZones } from "@/lib/aiSchedule";
import { PartnerNationalityPicker } from "./PartnerNationalityPicker";
import { comparable, type Intake } from "./usePartnerIntake";

export type PartnerTranslate = (key: string, params?: Record<string, string | number>) => string;
const selectClass = "h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm";
const rowClass = "space-y-3 rounded-lg border bg-muted/25 p-3";
const text = (parts: string[]) => parts.filter(part => part.trim()).join(" · ");
const without = <T,>(items: T[], index: number) => items.filter((_, i) => i !== index);
const replace = <T,>(items: T[], index: number, item: T) => items.map((old, i) => i === index ? item : old);
const distinct = <T,>(items: T[], key: (row: T) => string) => [...new Map(items.map(item => [key(item), item])).values()];
const emptyGrade: PartnerGradeRule = { qualification: "", minimum: "", scale: "" };
const emptyAge: PartnerAgeRule = { minimum: "", maximum: "", gap: "", unrestricted: false };
const emptyCalendar: PartnerCalendarRow = { term: "", opensOn: "", deadline: "", deadlineTime: "", timeZone: "" };
const emptyFee: PartnerFeeRow = { title: "", amount: "", currency: "", due: "" };
const emptyExam: PartnerLanguageExam = { exam: "", name: "", minimum: "", sectionScores: "" };
const timeZones = ["UTC", ...listTimeZones().filter(zone => zone !== "UTC")];

export const structuredPartnerFields: PartnerIntakeField[] = ["requiredDocuments", "calendar", "minimumGrade", "ageLimit",
  "academicExams", "languageScores", "excludedNationalities", ...partnerFeeFields];

type Props = {
  field: PartnerIntakeField;
  programmeLevel?: PartnerDocumentLevel;
  details: PartnerIntakeDetails;
  data: Intake;
  programs: PartnerProgramRow[];
  t: PartnerTranslate;
  locale: string;
  disabled: boolean;
  update: (change: Partial<PartnerIntakeDetails>) => void;
  confirm: (change: Partial<PartnerIntakeDetails>, answer: string) => void;
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 content-start gap-1 text-sm"><span className="font-medium">{label}</span>{children}</label>;
}

function Choice({ checked, change, children, disabled }: { checked: boolean; change: (value: boolean) => void; children: ReactNode; disabled: boolean }) {
  return <label className="flex items-center gap-2 text-sm"><Checkbox checked={checked} disabled={disabled}
    onCheckedChange={value => change(value === true)} />{children}</label>;
}

function Remove({ t, remove }: { t: PartnerTranslate; remove: () => void }) {
  return <Button type="button" size="icon" variant="ghost" aria-label={t("common.remove")} onClick={remove}><X className="size-4" /></Button>;
}

function Add({ children, add, disabled }: { children: ReactNode; add: () => void; disabled?: boolean }) {
  return <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={add}><Plus className="size-4" />{children}</Button>;
}

function Confirm({ props, patch, answer, invalid }: { props: Props; patch: Partial<PartnerIntakeDetails>; answer: string; invalid?: boolean }) {
  const { t, field, details, confirm, disabled } = props;
  const valid = !invalid && partnerIntakeValue.safeParse(answer).success && partnerDetailsComplete({ ...details, ...patch }, field);
  return <Button type="button" size="sm" variant="outline" disabled={disabled || !valid} onClick={() => confirm(patch, answer)}>
    {t("partnerIntake.confirmAnswer")}
  </Button>;
}

function Checklist({ props }: { props: Props }) {
  const { t, data, details, update, disabled, locale } = props;
  const [activeLevel, setLevel] = useState<PartnerDocumentLevel>("bachelor");
  const level = props.programmeLevel ?? activeLevel;
  const shownLevels = props.programmeLevel ? [props.programmeLevel] : partnerDocumentLevels;
  const noDocuments = props.programmeLevel ? (locale === "tr" ? "Evrak istenmiyor" : "No documents required") : t("partnerIntake.notOffered");
  const [custom, setCustom] = useState<Partial<Record<PartnerDocumentLevel, string>>>({});
  const [search, setSearch] = useState("");
  const ai = (data.suggestedDocuments ?? []).filter(item => !item.stage || item.stage === "application");
  const later = (data.suggestedDocuments ?? []).filter(item => item.stage && item.stage !== "application");
  const preparationNotes = data.suggestedDocumentNotes ?? [];
  const laterNotes = preparationNotes.filter(item => item.stage && item.stage !== "application");
  const laterStageLabel = (stage: string | undefined) => stage === "after_offer" ?
    (locale === "tr" ? "Teklif sonrası" : "After offer") : (locale === "tr" ? "Vize ve varış" : "Visa and arrival");
  const key = (item: PartnerRequiredDocument) => item.optionId ? "option:" + item.optionId : `${item.code ?? ""}:${comparable(item.name)}`;
  const offered = new Set(data.catalogue?.programs.map(program => partnerCatalogueLevel(program.degree)));
  const supported = (value: PartnerDocumentLevel) => value === "bachelor" || value === "master" ||
    offered.has(value) || ai.some(item => item.scope === value);
  const suggested = (level: PartnerDocumentLevel) => ai.filter(item => item.scope === level || item.scope === "all" && supported(level));
  const suggestedNotes = (level: PartnerDocumentLevel) => {
    const notes = distinct(preparationNotes.filter(item => item.stage === "application" && (item.scope === level || item.scope === "all")),
      item => comparable(item.value)).map(item => item.value).join("\n");
    return notes.length <= partnerDocumentNotesLimit ? notes : "";
  };
  const initial = (level: PartnerDocumentLevel) => ({
    documents: distinct(suggested(level).map(({ code, name, optionId, condition, mandatory }) => ({ code, name, optionId, condition, mandatory })), key).slice(0, 12),
    notes: suggestedNotes(level), notOffered: false,
  });
  const levelNames: Record<PartnerDocumentLevel, string> = {
    associate: t("partnerIntake.associate"), bachelor: t("universityOnboarding.bachelor"), master: t("universityOnboarding.master"),
    doctorate: locale === "tr" ? "Doktora" : "PhD", language_course: locale === "tr" ? "Dil kursu" : "Language course",
  };
  const commonBase = (level: PartnerDocumentLevel) => level === "bachelor" || level === "master";
  const levelGuard = { documents: [], notes: "", notOffered: true };
  const chosen: PartnerDocumentChecklist = details.checklist ?? (props.programmeLevel ?
    { bachelor: levelGuard, master: levelGuard, [level]: initial(level) } : { bachelor: initial("bachelor"), master: initial("master") });
  if (!details.checklist) for (const level of partnerDocumentLevels) {
    if (!commonBase(level) && ai.some(item => item.scope === level)) chosen[level] = initial(level);
  }
  const set = (level: PartnerDocumentLevel, part: NonNullable<PartnerDocumentChecklist[PartnerDocumentLevel]>) => {
    const checklist = { ...chosen, [level]: part };
    if (!commonBase(level) && !part.notOffered && !part.documents.length && !part.notes.trim()) delete checklist[level];
    update({ checklist });
  };
  const answer = shownLevels.flatMap(level => {
    const part = chosen[level];
    return part ? [text([props.programmeLevel ? "" : levelNames[level], part.notOffered ? noDocuments :
      part.documents.map(item => item.name).join(", "), part.notes])] : [];
  }).join("\n");
  return <div className="space-y-3">
    <Tabs value={level} onValueChange={value => setLevel(partnerDocumentLevel.parse(value))}>
      {!props.programmeLevel && <TabsList className="h-auto w-full flex-wrap justify-start gap-1" aria-label={t("courseFinderPage.studyLevel")}>
        {partnerDocumentLevels.map(level => <TabsTrigger key={level} value={level}>{levelNames[level]}</TabsTrigger>)}
      </TabsList>}
      {shownLevels.map(level => {
      const part = chosen[level] ?? { documents: [], notes: "", notOffered: false };
      const note = suggestedNotes(level);
      const additional = initial(level).documents.filter(item => !part.documents.some(document => key(document) === key(item)))
        .slice(0, 12 - part.documents.length);
      const catalogueOptions: PartnerRequiredDocument[] = (data.catalogue?.documents ?? []).map(option =>
        ({ code: option.value, name: option.label, optionId: option.id }));
      const sourced = distinct([...suggested(level), ...ai.filter(item => item.scope === "unspecified"), ...part.documents], key);
      const options = distinct([...catalogueOptions, ...sourced, ...part.documents], key)
        .filter(item => !search || comparable(item.name).includes(comparable(search)) || part.documents.some(doc => key(doc) === key(item)));
      const currentCodes = data.catalogue?.levelDocuments[level] ?? [];
      const programmeRules = data.catalogue?.programs.filter(program => partnerCatalogueLevel(program.degree) === level && program.documents.length) ?? [];
      const activeIds = new Set(catalogueOptions.map(option => option.optionId));
      const name = custom[level]?.trim() ?? "";
      return <TabsContent key={level} value={level}><fieldset className={rowClass}>
        <legend className="px-1 text-sm font-semibold">{props.programmeLevel ? (locale === "tr" ? "Gerekli belgeler" : "Required documents") : levelNames[level]}</legend>
        <Choice disabled={disabled} checked={part.notOffered} change={checked => set(level, { ...part, notOffered: checked, documents: checked ? [] : part.documents })}>
          {noDocuments}</Choice>
        {!part.notOffered && <>
          {additional.length > 0 && <Button type="button" size="sm" variant="outline" disabled={disabled}
            onClick={() => set(level, { ...part, documents: [...part.documents, ...additional] })}>
            {locale === "tr" ? "Belgedeki evrakları ekle" : "Add checklist suggestions"}</Button>}
          {!props.programmeLevel && (currentCodes.length > 0 || programmeRules.length > 0) && <details className="rounded-md border bg-background p-2 text-sm">
            <summary className="cursor-pointer font-medium">{locale === "tr" ? "Katalogdaki mevcut evrak kuralları" : "Current catalogue document rules"}</summary>
            {currentCodes.length > 0 && <p className="mt-2 text-muted-foreground">{currentCodes.map(rule =>
              (catalogueOptions.find(option => option.code === rule.code)?.name ?? rule.code) + (rule.mandatory ? " *" : "")).join(", ")}</p>}
            {programmeRules.map(program => <p className="mt-1 text-xs" key={program.id}>{program.name} · {program.documents.map(rule =>
              (catalogueOptions.find(option => option.code === rule.code)?.name ?? rule.code) + (rule.mandatory ? " *" : "")).join(", ")}</p>)}
          </details>}
          {catalogueOptions.length > 8 && <Input value={search} onChange={event => setSearch(event.target.value)}
            aria-label={locale === "tr" ? "Evrak türü ara" : "Search document types"} placeholder={locale === "tr" ? "Evrak türü ara" : "Search document types"} />}
          <div className="grid max-h-72 gap-2 overflow-y-auto rounded-md border bg-background p-2">{options.map(item => {
            const current = part.documents.find(document => key(document) === key(item));
            const source = "documentId" in item && typeof item.documentId === "string" ? data.documents.find(file => file.id === item.documentId)?.name : undefined;
            return <div className="space-y-1" key={key(item)}>
              <Choice checked={Boolean(current)} disabled={disabled || !current && part.documents.length >= 12}
                change={value => {
                  const option = { code: item.code, name: item.name, optionId: item.optionId, condition: item.condition, mandatory: item.mandatory };
                  set(level, { ...part, documents: value ? [...part.documents, option] : part.documents.filter(document => key(document) !== key(item)) });
                }}>
                <span className="break-words">{item.name} {current?.optionId && !activeIds.has(current.optionId) &&
                  <span className="text-xs text-muted-foreground">({locale === "tr" ? "Eski seçenek" : "Retired option"})</span>}</span>
              </Choice>
              {source && <p className="ps-6 text-xs text-muted-foreground">{source}{!item.optionId && (locale === "tr" ? " · Teyit gerekli" : " · Needs review")}</p>}
              {current && <details className="ps-6 text-xs text-muted-foreground">
                <summary className="cursor-pointer">{locale === "tr" ? "Evrak koşulu" : "Document condition"}</summary>
                <Input className="mt-1" maxLength={300} value={current.condition ?? ""}
                  aria-label={locale === "tr" ? "Evrak koşulu" : "Document condition"}
                  onChange={event => set(level, { ...part, documents: part.documents.map(value =>
                    key(value) === key(item) ? { ...value, condition: event.target.value } : value) })} />
              </details>}
            </div>;
          })}</div>
          <div className="flex items-end gap-2">
            <Field label={t("partnerIntake.documentName")}><Input maxLength={100} value={custom[level] ?? ""} onChange={event => setCustom({ ...custom, [level]: event.target.value })} /></Field>
            <Add disabled={!name || part.documents.length >= 12 || options.some(item => comparable(item.name) === comparable(name))} add={() => {
              set(level, { ...part, documents: [...part.documents, { name }] });
              setCustom({ ...custom, [level]: "" });
            }}>{t("common.add")}</Add>
          </div>
          <Field label={t("partnerIntake.certificationNotes")}><Textarea rows={3} maxLength={partnerDocumentNotesLimit} value={part.notes} onChange={event => set(level, { ...part, notes: event.target.value })} /></Field>
          {!part.notes && note && <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => set(level, { ...part, notes: note })}>
            {locale === "tr" ? "Belgedeki hazırlık notlarını ekle" : "Add preparation notes from documents"}</Button>}
        </>}
      </fieldset></TabsContent>;
    })}</Tabs>
    {(later.length > 0 || laterNotes.length > 0) && <details className={rowClass}>
      <summary className="cursor-pointer text-sm font-semibold">{locale === "tr" ? "İleriki aşamalarda istenen belgeler" : "Documents required later"}</summary>
      <ul className="list-disc space-y-2 ps-5 text-sm">{distinct(later, item => `${item.stage}:${item.scope}:${key(item)}`).map(item =>
        <li key={`${item.stage}:${item.scope}:${key(item)}`}>
          <div>{item.name}</div>
          <span className="text-xs text-muted-foreground">{laterStageLabel(item.stage)} · {data.documents.find(file => file.id === item.documentId)?.name}</span>
        </li>)}{distinct(laterNotes, item => `${item.stage}:${comparable(item.value)}`).map(item =>
        <li key={`${item.stage}:${comparable(item.value)}`}>
          <div>{item.value}</div>
          <span className="text-xs text-muted-foreground">{laterStageLabel(item.stage)} · {data.documents.find(file => file.id === item.documentId)?.name}</span>
        </li>)}</ul>
    </details>}
    <Confirm props={props} patch={{ checklist: chosen }} answer={answer} />
  </div>;
}

function Calendar({ props }: { props: Props }) {
  const { t, data, details, update, disabled, locale } = props;
  const intakeListId = useId();
  const [periodId, setPeriodId] = useState("");
  const periods = data.catalogue?.periods ?? [];
  const terms = data.catalogue?.intake ?? [];
  const suggestions = distinct((data.suggestedCalendar ?? []).map(({ documentId: _source, ...row }) => row).filter(row => row.term),
    row => JSON.stringify(row)).slice(0, partnerCalendarLimit);
  const rows = details.calendar ?? suggestions;
  const remainingSuggestions = details.calendar ? distinct(suggestions, row => comparable(row.term))
    .filter(suggestion => !rows.some(row => comparable(row.term) === comparable(suggestion.term)))
    .slice(0, partnerCalendarLimit - rows.length) : [];
  const set = (calendar: PartnerCalendarRow[]) => update({ calendar });
  const answer = rows.map(row => text([row.term, row.opensOn && text([t("partnerIntake.opensOn"), row.opensOn]),
    row.deadline && text([t("universityOnboarding.deadline"), row.deadline, row.deadlineTime, row.timeZone]), row.campus ?? "", row.notes ?? ""])).join("\n");
  return <div className="space-y-3">
    <datalist id={intakeListId}>{terms.map(term => <option key={term.id} value={term.value}>{term.label}</option>)}</datalist>
    {rows.map((row, index) => <div key={index} className={rowClass}>
      <div className="flex items-end gap-2"><div className="flex-1"><Field label={t("partnerIntake.term")}><Input maxLength={70} list={intakeListId} value={row.term}
        readOnly={Boolean(row.periodId)}
        onChange={event => set(replace(rows, index, { ...row, term: event.target.value,
          intakeOptionId: matchCatalogueChoice(terms, event.target.value)?.id }))} /></Field></div><Remove t={t} remove={() => set(without(rows, index))} /></div>
      {row.campus && <p className="text-xs text-muted-foreground">{row.campus}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label={t("partnerIntake.opensOn")}><Input type="date" value={row.opensOn} max={row.deadline || undefined} onChange={event => set(replace(rows, index, { ...row, opensOn: event.target.value }))} /></Field>
        <Field label={t("universityOnboarding.deadline")}><Input type="date" value={row.deadline} min={row.opensOn || undefined} onChange={event => set(replace(rows, index, { ...row, deadline: event.target.value }))} /></Field>
        <Field label={t("partnerIntake.deadlineTime")}><Input type="time" value={row.deadlineTime} onChange={event => set(replace(rows, index, { ...row, deadlineTime: event.target.value }))} /></Field>
        <Field label={t("partnerIntake.timeZone")}><select className={selectClass} aria-label={t("partnerIntake.timeZone")} value={row.timeZone} onChange={event => set(replace(rows, index, { ...row, timeZone: event.target.value }))}>
          <option value="">—</option>{[...new Set([...(row.timeZone ? [row.timeZone] : []), ...timeZones])].map(zone => <option key={zone}>{zone}</option>)}
        </select></Field>
      </div>
      <Field label={locale === "tr" ? "Dönem kapsamı ve notları" : "Intake scope and notes"}><Textarea rows={2} maxLength={240} value={row.notes ?? ""}
        onChange={event => set(replace(rows, index, { ...row, notes: event.target.value }))} /></Field>
    </div>)}
    {periods.length > 0 && <div className="flex flex-wrap items-end gap-2 rounded-md border p-2">
      <Field label={locale === "tr" ? "Katalogdaki dönemler" : "Catalogue intakes"}><select className={selectClass}
        aria-label={locale === "tr" ? "Katalogdaki dönemler" : "Catalogue intakes"} value={periodId}
        onChange={event => setPeriodId(event.target.value)}><option value="">—</option>{periods.map(period =>
          <option key={period.id} value={period.id} disabled={rows.some(row => row.periodId === period.id)}>
            {text([period.term, period.campus ?? "", period.deadline ?? ""])}
          </option>)}</select></Field>
      <Add disabled={!periodId || rows.length >= partnerCalendarLimit} add={() => {
        const period = periods.find(item => String(item.id) === periodId);
        if (period && !rows.some(row => row.periodId === period.id)) set([...rows, { ...emptyCalendar, periodId: period.id,
          term: period.term, campus: period.campus ?? undefined, opensOn: period.opensOn ?? "", deadline: period.deadline ?? "", timeZone: period.timeZone }]);
        setPeriodId("");
      }}>{locale === "tr" ? "Katalogdan ekle" : "Add from catalogue"}</Add>
    </div>}
    <div className="flex flex-wrap gap-2"><Add disabled={rows.length >= partnerCalendarLimit} add={() => set([...rows, emptyCalendar])}>{t("partnerIntake.addIntake")}</Add>
      {remainingSuggestions.length > 0 && <Add disabled={disabled} add={() => set([...rows, ...remainingSuggestions])}>
        {locale === "tr" ? "Belgedeki dönemleri ekle" : "Add intakes from documents"}</Add>}
      <Confirm props={props} patch={{ calendar: rows }} answer={answer} invalid={rows.some(row => !partnerCalendarRow.safeParse(row).success)} /></div>
  </div>;
}

type Level = typeof partnerStudyLevels[number];
function LevelSwitch({ level, setLevel, t, completed }: { level: Level; setLevel: (level: Level) => void; t: PartnerTranslate; completed: (level: Level) => boolean }) {
  return <div className="flex flex-wrap gap-1.5" aria-label={t("courseFinderPage.studyLevel")} role="group">
    {partnerStudyLevels.map(item => <Button key={item} type="button" size="sm" variant={item === level ? "default" : "outline"}
      aria-pressed={item === level} onClick={() => setLevel(item)}>{t("partnerIntake." + item)}{completed(item) && <span aria-hidden="true">✓</span>}</Button>)}
  </div>;
}

function GradeInputs({ rule, update, t, scales }: { rule: PartnerGradeRule; update: (rule: PartnerGradeRule) => void; t: PartnerTranslate; scales: PartnerGradeChoice[] }) {
  const qualification = partnerCatalogueQualification(rule.qualification);
  const { option, score } = catalogueGrade(rule, scales);
  const [customQualification, setCustomQualification] = useState(false);
  const [customScale, setCustomScale] = useState(false);
  const otherQualification = customQualification || Boolean(rule.qualification && !qualification);
  const otherScale = customScale || Boolean(rule.scale && !option);
  const qualificationLabels = { high_school: t("universityOnboarding.highSchool"), bachelor: t("universityOnboarding.bachelor"), master: t("universityOnboarding.master") };
  return <div className="space-y-2">
    <div className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr]">
      <Field label={t("universityOnboarding.diploma")}><select className={selectClass} aria-label={t("universityOnboarding.diploma")} value={otherQualification ? "other" : qualification ?? ""}
        onChange={event => {
          setCustomQualification(event.target.value === "other");
          update({ ...rule, qualification: event.target.value === "other" ? "" : event.target.value });
        }}><option value="">—</option>{partnerPriorQualifications.map(code => <option key={code} value={code}>{qualificationLabels[code]}</option>)}
        <option value="other">{t("docTypes.other")}</option></select></Field>
      <Field label={t("universityOnboarding.minimumGrade")}><Input value={rule.minimum} inputMode="decimal" maxLength={30}
        aria-invalid={Boolean(rule.minimum && option && score === undefined)} onChange={event => update({ ...rule, minimum: event.target.value })} /></Field>
      <Field label={t("universityOnboarding.gradeScale")}><select className={selectClass} aria-label={t("universityOnboarding.gradeScale")} value={otherScale ? "other" : option?.id ?? ""}
        onChange={event => {
          setCustomScale(event.target.value === "other");
          const selected = scales.find(item => String(item.id) === event.target.value);
          update({ ...rule, scale: selected?.value ?? "", scaleOptionId: selected?.id });
        }}><option value="">—</option>{scales.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        <option value="other">{t("docTypes.other")}</option></select></Field>
    </div>
    {otherQualification && <Field label={t("universityOnboarding.diploma") + " · " + t("docTypes.other")}><Input value={rule.qualification} maxLength={120}
      onChange={event => update({ ...rule, qualification: event.target.value })} /></Field>}
    {otherScale && <Field label={t("universityOnboarding.gradeScale") + " · " + t("docTypes.other")}><Input value={rule.scale} maxLength={30}
      onChange={event => update({ ...rule, scale: event.target.value, scaleOptionId: undefined })} /></Field>}
  </div>;
}

function Grades({ props }: { props: Props }) {
  const { t, data, details, update, programs } = props;
  const [activeLevel, setLevel] = useState<Level>("bachelor");
  const level = props.programmeLevel === "language_course" ? "bachelor" : props.programmeLevel ?? activeLevel;
  const grades = details.grades ?? Object.fromEntries(partnerStudyLevels.flatMap(item => {
    const matches = distinct((data.suggestedGrades ?? []).filter(row => row.level === item).map(({ qualification, minimum, scale }) => ({ qualification, minimum, scale })), row => JSON.stringify(row));
    return matches.length === 1 ? [[item, matches[0]]] : [];
  }));
  const exceptions = details.gradeExceptions ?? [];
  const setGrade = (rule: PartnerGradeRule) => {
    const next = { ...grades, [level]: rule };
    if (!rule.qualification && !rule.minimum && !rule.scale) delete next[level];
    update({ grades: next });
  };
  const gradeText = ({ qualification, minimum, scale }: PartnerGradeRule) => text([qualification, [minimum, scale].filter(Boolean).join(" / ")]);
  const answer = props.programmeLevel ? (grades[level] ? gradeText(grades[level]) : "") :
    partnerStudyLevels.flatMap(item => grades[item] ? [text([t("partnerIntake." + item), gradeText(grades[item])])] : []).join("\n");
  const programmeOptions = [
    ...(data.catalogue?.programs ?? []).map(program => ({ value: "catalogue:" + program.id,
      label: text([program.name, program.degree ?? "", program.language ?? "", props.locale === "tr" ? "Katalog" : "Catalogue"]) })),
    ...programs.filter(program => program.values.name).map(program => ({ value: program.id,
      label: text([program.values.name ?? "", program.values.degree ?? "", program.values.language ?? ""]) })),
  ];
  const scales = data.catalogue?.grades ?? [];
  const valid = (row: PartnerGradeRule) => {
    const { option, score } = catalogueGrade(row, scales);
    return !row.minimum || !option || score !== undefined;
  };
  const current = data.catalogue?.current.grade;
  const currentGrade = current && text([current.qualification ? t("universityOnboarding." + (current.qualification === "high_school" ? "highSchool" : current.qualification)) : "",
    current.minimum == null ? "" : String(current.minimum), current.scale ?? ""]);
  return <div className="space-y-3">
    {!props.programmeLevel && <LevelSwitch level={level} setLevel={setLevel} t={t} completed={item => Boolean(grades[item])} />}
    {!props.programmeLevel && currentGrade && <p className="rounded-md bg-muted p-2 text-sm">{props.locale === "tr" ? "Katalogdaki üniversite varsayılanı" : "Current university catalogue default"} · {currentGrade}</p>}
    <div className={rowClass}><GradeInputs key={level} rule={grades[level] ?? emptyGrade} update={setGrade} t={t} scales={scales} /></div>
    {!props.programmeLevel && <details className="rounded-lg border p-3">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold"><ChevronDown className="size-4" />
        {t("partnerIntake.programExceptions")}{exceptions.length > 0 && <span className="text-muted-foreground">({exceptions.length})</span>}
      </summary>
      <div className="mt-3 space-y-3">{exceptions.map((exception, index) => {
        const change = (patch: Partial<typeof exception>) => update({ gradeExceptions: replace(exceptions, index, { ...exception, ...patch }) });
        return <div className={rowClass} key={index}>
          <div className="flex items-end gap-2"><div className="flex-1">
            {programmeOptions.length > 0 && <MultiSelectFilter options={programmeOptions}
              value={[...exception.programIds, ...(exception.catalogProgramIds ?? []).map(id => "catalogue:" + id)]}
              onChange={ids => change({ programIds: ids.filter(id => !id.startsWith("catalogue:")).slice(0, 250),
                catalogProgramIds: ids.filter(id => id.startsWith("catalogue:")).slice(0, 250).map(id => Number(id.slice(10))), programName: "" })}
              placeholder={t("partnerIntake.chooseProgrammes")} searchPlaceholder={t("partnerIntake.chooseProgrammes")} emptyText={t("partnerIntake.noProgrammeRows")}
              selectedText={count => t("partnerIntake.selectedCount", { count })} />}
            {!exception.programIds.length && !exception.catalogProgramIds?.length && <Field label={t("partnerIntake.programName")}><Input maxLength={150} value={exception.programName} onChange={event => change({ programName: event.target.value })} /></Field>}
          </div><Remove t={t} remove={() => update({ gradeExceptions: without(exceptions, index) })} /></div>
          {(exception.catalogProgramIds ?? []).flatMap(id => {
            const program = data.catalogue?.programs.find(item => item.id === id);
            return program?.grade.minimum == null ? [] : [<p key={id} className="text-xs text-muted-foreground">
              {program.name} · {program.grade.minimum} / {program.grade.scale}</p>];
          })}
          <GradeInputs rule={exception} t={t} update={change} scales={scales} />
        </div>;
      })}<Add disabled={exceptions.length >= 20} add={() => update({ gradeExceptions: [...exceptions, { ...emptyGrade, programIds: [], programName: "" }] })}>{t("common.add")}</Add></div>
    </details>}
    <Confirm props={props} patch={{ grades, gradeExceptions: exceptions }} answer={answer} invalid={[...Object.values(grades), ...exceptions].some(row => !valid(row))} />
  </div>;
}

function Ages({ props }: { props: Props }) {
  const { t, data, details, update, disabled } = props;
  const [activeLevel, setLevel] = useState<Level>("bachelor");
  const level = props.programmeLevel === "language_course" ? "bachelor" : props.programmeLevel ?? activeLevel;
  const ages = details.ages ?? Object.fromEntries(partnerStudyLevels.flatMap(item => {
    const matches = distinct((data.suggestedAges ?? []).filter(row => row.level === item).map(({ minimum, maximum, gap, unrestricted }) => ({ minimum, maximum, gap, unrestricted })), row => JSON.stringify(row));
    return matches.length === 1 ? [[item, matches[0]]] : [];
  }));
  const age = ages[level] ?? emptyAge;
  const set = (value: PartnerAgeRule) => {
    if (!partnerAgeRule.safeParse(value).success) return;
    const next = { ...ages, [level]: value };
    if (!value.unrestricted && !value.minimum && !value.maximum && !value.gap) delete next[level];
    update({ ages: next });
  };
  const labels = { minimum: "minimumAge", maximum: "maximumAge", gap: "gapYears" } as const;
  const answer = partnerStudyLevels.flatMap(item => {
    const rule = ages[item];
    if (!rule) return [];
    return [text([props.programmeLevel ? "" : t("partnerIntake." + item), rule.unrestricted ? t("partnerIntake.noAgeOrGapLimit") :
      text((Object.keys(labels) as (keyof typeof labels)[]).map(key => rule[key] && text([t("partnerIntake." + labels[key]), rule[key]])))])];
  }).join("\n");
  return <div className="space-y-3">
    {!props.programmeLevel && <LevelSwitch level={level} setLevel={setLevel} t={t} completed={item => Boolean(ages[item])} />}
    <div className={rowClass}>
      <Choice checked={age.unrestricted} disabled={disabled} change={unrestricted => set({ ...emptyAge, unrestricted })}>{t("partnerIntake.noAgeOrGapLimit")}</Choice>
      {!age.unrestricted && <div className="grid gap-2 sm:grid-cols-3">{(Object.keys(labels) as (keyof typeof labels)[]).map(key =>
        <Field key={key} label={t("partnerIntake." + labels[key])}><Input type="number" min={0} max={120} step={1} value={age[key]}
          onChange={event => set({ ...age, [key]: event.target.value })} /></Field>)}</div>}
    </div>
    <Confirm props={props} patch={{ ages }} answer={answer} />
  </div>;
}

function ExamEditor({ props, language }: { props: Props; language: boolean }) {
  const { t, data, details, update, disabled, locale } = props;
  const options = (language ? data.catalogue?.exams : data.catalogue?.academicExams) ?? [];
  const sources = language ? data.suggestedLanguageExams ?? [] : (data.suggestedExams ?? []).map(row => ({ ...row, sectionScores: "" }));
  function fromSource({ exam, name, minimum, optionId, original, sectionScores }: PartnerLanguageExam): PartnerLanguageExam {
    const row = { exam, name, minimum, optionId, original, sectionScores };
    const result = catalogueExam(row, options);
    return result.option ? { ...row, exam: result.option.value, optionId: result.option.id, minimum: result.score } :
      { ...row, exam: "other", name: (name || original || exam).slice(0, 80), optionId: undefined };
  }
  const examIdentity = (row: PartnerLanguageExam) => JSON.stringify([
    row.optionId ?? comparable(row.exam === "other" ? row.name : row.exam),
    comparable(row.minimum).replace(/\s*[-–—]\s*/g, "-").replace(",", "."),
    comparable(row.sectionScores),
  ]);
  const seeded = distinct(sources.map(fromSource), examIdentity);
  const saved = language ? details.languageExams : details.academicExams;
  const rows: PartnerLanguageExam[] = saved ? distinct(saved.exams.map(row => {
    const value = { ...row, sectionScores: "sectionScores" in row ? row.sectionScores as string : "" };
    return row.optionId || !row.exam || row.exam === "other" ? value : fromSource(value);
  }), examIdentity) : seeded.slice(0, 16);
  const remainingSuggestions = saved ? distinct(seeded, examIdentity)
    .filter(suggestion => examIdentity(suggestion) && !rows.some(row => examIdentity(row) === examIdentity(suggestion)))
    .slice(0, 16 - rows.length) : [];
  const notRequired = saved?.notRequired ?? false;
  const languageConditions = language ? distinct(data.suggestedLanguageConditions ?? [], item => comparable(item.value)).map(item => item.value).join("\n") : "";
  const documentCondition = languageConditions.length <= 300 ? languageConditions : "";
  const conditional = language ? details.languageExams?.conditional ?? documentCondition : "";
  const examRequirement = details.academicExams?.requirement;
  const patch = (exams: PartnerLanguageExam[], none: boolean, note: string): Partial<PartnerIntakeDetails> => {
    const unique = distinct(exams, examIdentity);
    return language ? { languageExams: { exams: unique, notRequired: none, conditional: note } } :
      { academicExams: { exams: unique.map(({ sectionScores: _sections, ...exam }) => partnerAcademicExam.parse(exam)),
        notRequired: none, requirement: examRequirement } };
  };
  const change = (exams: PartnerLanguageExam[]) => update(patch(exams, false, conditional));
  const notes = conditional ? text([t("universityOnboarding.conditional"), conditional]) : "";
  const answer = [notRequired ? t("partnerIntake.noExam") : rows.map(row => text([
    options.find(option => option.id === row.optionId)?.label ?? (row.name || row.original || (row.exam === "other" ? "" : row.exam)),
    row.minimum, row.sectionScores,
  ])).join("\n"), notes].filter(Boolean).join("\n");
  const scoreIssue = (row: PartnerLanguageExam) => {
    const rule = options.find(option => option.id === row.optionId)?.rule;
    return Boolean(rule && row.minimum && !scoreValid(rule, row.minimum.replace(",", ".")));
  };
  const current = language ? data.catalogue?.current.language ?? [] : [];
  return <div className="space-y-3">
    {!props.programmeLevel && current.length > 0 && <p className="rounded-md bg-muted p-2 text-sm">
      {locale === "tr" ? "Katalogdaki mevcut dil koşulu" : "Current catalogue language requirements"} · {current.map(row =>
        [matchCatalogueChoice(options, row.test)?.label ?? row.test, row.overall].join(" ")).join(", ")}
    </p>}
    <Choice checked={notRequired} disabled={disabled} change={none => update(patch(none ? [] : rows, none, conditional))}>{t("partnerIntake.noExam")}</Choice>
    {!notRequired && <>
      {!language && props.programmeLevel && <Field label={locale === "tr" ? "Sınav koşulu" : "Exam requirement"}>
        <select className={selectClass} value={examRequirement ?? ""} onChange={event => {
          const next = patch(rows, false, "");
          if (next.academicExams) update({ academicExams: { ...next.academicExams,
            requirement: (event.target.value || undefined) as typeof examRequirement } });
        }}>
          <option value="">{locale === "tr" ? "Teyit gerekli" : "Needs confirmation"}</option>
          <option value="optional">{locale === "tr" ? "İsteğe bağlı" : "Optional"}</option>
          <option value="one_of">{locale === "tr" ? "Bir sınav zorunlu" : "One accepted exam required"}</option>
          <option value="all">{locale === "tr" ? "Tüm sınavlar zorunlu" : "All listed exams required"}</option>
        </select>
      </Field>}
      {rows.map((row, index) => {
        const selected = options.find(option => option.id === row.optionId);
        const rule = selected?.rule;
        const choices = rule?.kind === "levels" ? rule.levels : rule?.inputMode === "select" ?
          Array.from({ length: Math.round((rule.max! - rule.min!) / rule.step!) + 1 }, (_, i) => String(Number((rule.min! + i * rule.step!).toFixed(2)))) : undefined;
        const changeRow = (patchRow: Partial<PartnerLanguageExam>) => change(replace(rows, index, { ...row, ...patchRow }));
        const selection = selected ? String(selected.id) : row.optionId ? "retired" : row.exam === "other" ? "other" : "";
        const files = [...new Set(sources.filter(source => examIdentity(fromSource(source)) === examIdentity(row))
          .map(source => data.documents.find(document => document.id === source.documentId)?.name).filter(Boolean))];
        return <div key={index} className={rowClass}>
          <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
            <Field label={t("exams.select")}><select className={selectClass} aria-label={t("exams.select")} value={selection} onChange={event => {
              const choice = options.find(option => String(option.id) === event.target.value);
              changeRow({ exam: choice?.value ?? event.target.value,
                name: choice?.label.slice(0, 80) ?? (event.target.value === "other" ? row.name : ""), optionId: choice?.id,
                original: undefined, minimum: "", sectionScores: "" });
            }}>
              <option value="">—</option>{options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
              {selection === "retired" && <option value="retired">{row.name || row.original || row.exam} ({locale === "tr" ? "Eski seçenek" : "Retired option"})</option>}
              <option value="other">{t("docTypes.other")}</option>
            </select></Field>
            <Field label={t("partnerIntake.minimumScore")}>{choices ? <select className={selectClass} aria-label={t("partnerIntake.minimumScore")} value={row.minimum} onChange={event => changeRow({ minimum: event.target.value })}>
              <option value="">—</option>{choices.map(value => <option key={value}>{value}</option>)}
              {row.minimum && !choices.includes(row.minimum) && <option>{row.minimum}</option>}
            </select> : <Input inputMode={row.exam === "other" ? "text" : "decimal"} value={row.minimum} maxLength={30} aria-invalid={scoreIssue(row)} onChange={event => changeRow({ minimum: event.target.value })} />}</Field>
            <Remove t={t} remove={() => change(without(rows, index))} />
          </div>
          {row.exam === "other" && <Field label={t("exams.name")}><Input maxLength={80} value={row.name} onChange={event => changeRow({ name: event.target.value })} /></Field>}
          {language && <Field label={t("partnerIntake.sectionScores")}><Input maxLength={130} value={row.sectionScores} onChange={event => changeRow({ sectionScores: event.target.value })} /></Field>}
          {files.length > 0 && <p className="text-xs text-muted-foreground">{files.join(" · ")}</p>}
          {row.name && !selected && <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
            {locale === "tr" ? "Katalog eşleştirmesi teyit bekliyor" : "Catalogue match needs review"}
          </p>}
          {scoreIssue(row) && <p role="status" className="text-sm text-destructive">{t("universityOnboarding.invalidValue")}</p>}
        </div>;
      })}
      <div className="flex flex-wrap gap-2">
        <Add disabled={rows.length >= 16} add={() => change([...rows, emptyExam])}>{t("universityOnboarding.addLanguage")}</Add>
        {remainingSuggestions.length > 0 && <Add disabled={disabled} add={() => change([...rows, ...remainingSuggestions])}>
          {locale === "tr" ? "Belgedeki sınavları ekle" : "Add exams from documents"}</Add>}
      </div>
    </>}
    {language && <>
      <Field label={t("universityOnboarding.conditional")}><Textarea rows={2} maxLength={300} value={conditional} onChange={event => update(patch(rows, notRequired, event.target.value))} /></Field>
      {!conditional && documentCondition && !notRequired && <Button type="button" size="sm" variant="outline" disabled={disabled}
        onClick={() => update(patch(rows, false, documentCondition))}>{locale === "tr" ? "Belgedeki dil koşulunu ekle" : "Add the language condition from documents"}</Button>}
    </>}
    <Confirm props={props} patch={patch(rows, notRequired, conditional)} answer={answer} invalid={rows.some(scoreIssue)} />
  </div>;
}

function Fees({ props, kind }: { props: Props; kind: PartnerFeeField }) {
  const { t, data, details, update, disabled } = props;
  const optionsId = useId();
  const currencies = data.catalogue?.currency ?? [];
  const suggestions = distinct((data.suggestedFees ?? []).filter(fee => fee.field === kind).map(({ title, amount, currency, due }) =>
    ({ title, amount, currency, due })), row => JSON.stringify(row)).slice(0, 10);
  const saved = details.fees?.[kind];
  const rows = saved?.rows ?? suggestions;
  const none = saved?.none ?? false;
  const patch = (newRows: PartnerFeeRow[], noFee: boolean) => ({ fees: { ...details.fees, [kind]: { rows: newRows, none: noFee } } });
  const change = (newRows: PartnerFeeRow[]) => update(patch(newRows, false));
  const answer = none ? t("partnerIntake.noFee") : rows.map(row => text([row.title, [row.amount, row.currency].filter(Boolean).join(" "), row.due])).join("\n");
  return <div className="space-y-3">
    <Choice checked={none} disabled={disabled} change={noFee => update(patch(noFee ? [] : rows, noFee))}>{t("partnerIntake.noFee")}</Choice>
    {!none && <>
      <datalist id={optionsId}>{["allApplicants", "euApplicants", "nonEuApplicants"].map(item => <option key={item} value={t("partnerIntake." + item)} />)}</datalist>
      {rows.map((row, index) => {
        const set = (value: Partial<PartnerFeeRow>) => change(replace(rows, index, { ...row, ...value }));
        return <div className={rowClass} key={index}>
          <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
            <Field label={t("partnerIntake.feeTitle")}><Input list={optionsId} maxLength={80} value={row.title} onChange={event => set({ title: event.target.value })} /></Field>
            <Field label={t("financePage.amount")}><Input inputMode="decimal" value={row.amount} onChange={event => {
              if (/^(?:\d{1,9}(?:[.,]\d{0,3})?)?$/.test(event.target.value)) set({ amount: event.target.value });
            }} /></Field>
            <Field label={t("financePage.currency")}><select className={selectClass} aria-label={t("financePage.currency")} value={row.currency} onChange={event => {
              const choice = matchCatalogueChoice(currencies, event.target.value);
              set({ currency: event.target.value, currencyOptionId: choice?.id });
            }}>
              <option value="">—</option>{currencies.map(option => <option key={option.id} value={option.value}>{option.label}</option>)}
              {row.currency && !currencies.some(option => option.value === row.currency) &&
                <option value={row.currency}>{row.currency} ({props.locale === "tr" ? "Teyit gerekli" : "Needs review"})</option>}
            </select></Field><Remove t={t} remove={() => change(without(rows, index))} />
          </div>
          <Field label={t("partnerIntake.dueWhen")}><Input maxLength={90} value={row.due} onChange={event => set({ due: event.target.value })} /></Field>
        </div>;
      })}<Add disabled={rows.length >= 10} add={() => change([...rows, emptyFee])}>{t("partnerIntake.addFee")}</Add>
    </>}
    <Confirm props={props} patch={patch(rows, none)} answer={answer} invalid={rows.some(row => row.amount && /[.,]$/.test(row.amount))} />
  </div>;
}

function Nationalities({ props }: { props: Props }) {
  const { t, data, details, update, disabled, locale } = props;
  const countries = data.countries ?? [];
  const names = new Map(countries.map(country => [country.code, country.name]));
  const selection = details.nationalities ?? {
    codes: [...new Set([...(data.suggestedNationalities ?? []).filter(code => names.has(code)), ...countries.filter(country =>
      data.answers.excludedNationalities?.split("\n").some(name => comparable(name) === comparable(country.name))).map(country => country.code)])],
    notes: "", none: false,
  };
  const change = (patch: Partial<typeof selection>) => update({ nationalities: { ...selection, ...patch } });
  const namesText = selection.codes.map(code => names.get(code) ?? code).join("\n");
  const answer = selection.none ? t("universityOnboarding.noneExcluded") : [namesText.length > 1600 ? selection.codes.join(", ") : namesText, selection.notes].filter(Boolean).join("\n");
  const current = data.catalogue?.current;
  return <div className="space-y-3">
    {!props.programmeLevel && current && current.excludedNationalities.length > 0 && <p className="rounded-md bg-muted p-2 text-sm">
      {locale === "tr" ? "Katalogdaki mevcut istisnalar" : "Current catalogue exclusions"} · {current.excludedNationalities.map(code => names.get(code) ?? code).join(", ")}
    </p>}
    <Choice checked={selection.none} disabled={disabled} change={none => change({ none, codes: none ? [] : selection.codes })}>{t("universityOnboarding.noneExcluded")}</Choice>
    {!selection.none && <>
      <PartnerNationalityPicker countries={countries} selected={selection.codes} onChange={codes => change({ codes })} locale={locale} t={t} disabled={disabled} />
      <Field label={t("partnerIntake.nationalityNotes")}><Textarea rows={2} maxLength={500} value={selection.notes} onChange={event => change({ notes: event.target.value })} /></Field>
    </>}
    <Confirm props={props} patch={{ nationalities: selection }} answer={answer} />
  </div>;
}

export function PartnerStructuredField(props: Props) {
  const { field, disabled } = props;
  const editor = field === "requiredDocuments" ? <Checklist props={props} /> : field === "calendar" ? <Calendar props={props} /> :
    field === "minimumGrade" ? <Grades props={props} /> : field === "ageLimit" ? <Ages props={props} /> :
    field === "academicExams" || field === "languageScores" ? <ExamEditor props={props} language={field === "languageScores"} /> :
    field === "excludedNationalities" ? <Nationalities props={props} /> : <Fees props={props} kind={field as PartnerFeeField} />;
  return <fieldset className="min-w-0" disabled={disabled}>{editor}</fieldset>;
}
