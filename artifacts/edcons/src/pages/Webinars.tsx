import { translateUi } from "@/lib/ui-localization";
import { useState, useEffect, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import {
  Workflow,
  Bell,
  ImagePlus,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Clock,
  Copy,
  Download,
  MapPin,
  Plus,
  Video,
  X,
  Share2,
  CalendarPlus,
} from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { eventISO, localTime, calendarLink } from "@/lib/eventClock";
import "./Webinars.css";

type Channel = "email" | "whatsapp";
type Rule = {
  channel: Channel;
  template: number;
  sender: number;
  minutes: number;
  revision: number;
};
type Reply = {
  name: string;
  userId: number;
  answer: boolean;
  attended: boolean | null;
  email: boolean;
  whatsapp: boolean;
};
type Pipeline = { id: string; name: string };
type Draft = {
  pipelineId?: string | null;
  id: string;
  revision: number;
  title: string;
  description: string;
  kind: string;
  mode: string;
  start: string;
  zone: string;
  duration: number;
  venue: string;
  meeting: string;
  status: string;
  audiences: string[];
  responsible: number;
  branchId: number;
  reminders: Rule[];
  media: (string | number | null)[];
};
type Item = Draft & {
  pipeline?: Pipeline;
  pipelineUnavailable?: boolean;
  channels: Channel[];
  slots: number[];
  yes: number;
  no: number;
  attended: number;
  mine: Reply | null;
  replies: Reply[];
  jobs: { state: string; channel: string; count: number }[];
};
type Team = {
  branches: { id: number; name: string }[];
  people: { id: number; name: string; branchId: number; role: string }[];
};
type Options = Record<
  Channel,
  {
    deliveryEnabled: boolean;
    accounts: { id: number; displayName: string; revision?: number }[];
    templates: {
      id: number;
      name: string;
      language: string;
      subject?: string;
    }[];
  }
>;
type Txt = (a: string, b: string) => string;
const get = <T,>(url: string) => customFetch<T>(url);
const send = (url: string, value: unknown) =>
  customFetch<{ id?: string }>("/api/webinars" + url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
const src = (s: Item, i: number) =>
  "/api/webinars/" + s.id + "/media/" + i + "?v=" + s.revision;
const fmt = (s: Item, locale: string) =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: s.zone,
  }).format(new Date(s.start)) +
  " · " +
  s.zone;
const roles = ["agent", "sub_agent", "student", "staff"];
function seed(s?: Item): Draft {
  return {
    id: s?.id ?? crypto.randomUUID(),
    revision: s?.revision ?? 0,
    pipelineId: s?.pipelineUnavailable ? undefined : s?.pipeline?.id ?? null,
    branchId: s?.branchId ?? 0,
    responsible: s?.responsible ?? 0,
    title: s?.title ?? "",
    description: s?.description ?? "",
    kind: s?.kind ?? "webinar",
    mode: s?.mode ?? "online",
    start: s?.start ?? "",
    duration: s?.duration ?? 60,
    zone: s?.zone ?? "Europe/Istanbul",
    meeting: s?.meeting ?? "",
    venue: s?.venue ?? "",
    status: s?.status ?? "draft",
    reminders: s?.reminders ?? [],
    audiences: s?.audiences ?? ["agent"],
    media: [0, 1, 2, 3].map((i) => (s?.slots.includes(i) ? i : null)),
  };
}
async function imageData(file: File) {
  if (
    file.size > 8 * 1024 * 1024 ||
    !["image/jpeg", "image/png", "image/webp"].includes(file.type)
  )
    throw Error();
  const img = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1600 / img.width, 1200 / img.height);
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.9, 0.8, 0.68, 0.55, 0.4]) {
      const data = canvas.toDataURL("image/webp", q);
      if (data.length <= 240000) return data;
    }
    throw Error();
  } finally {
    img.close();
  }
}
function Editor({
  s,
  t,
  done,
  close,
}: {
  s?: Item;
  t: Txt;
  done: (id: string) => void;
  close: () => void;
}) {
  const [d, set] = useState(() => seed(s)),
    [wall, time] = useState(s ? localTime(s.start, s.zone) : "");
  const [busy, lock] = useState(false),
    [error, fail] = useState("");
  const { data: team } = useQuery({
    queryKey: ["eventTeam"],
    queryFn: () => get<Team>("/api/work-pipelines/options"),
  });
  const { data: options } = useQuery({
    queryKey: ["eventOptions"],
    queryFn: () => get<Options>("/api/webinars/options"),
  });
  const pipelines = useQuery({
    queryKey: ["eventPipelines", d.branchId],
    queryFn: () => get<Pipeline[]>("/api/webinars/pipelines?branchId=" + d.branchId),
    enabled: !!d.branchId,
    gcTime: 0,
    retry: false,
  });
  const boards = pipelines.data ?? [];
  const missing = d.pipelineId && !boards.some(b => b.id === d.pipelineId);
  const change = (patch: Partial<Draft>) =>
    set((prev) => ({ ...prev, ...patch }));
  function rule(i: number, patch: Partial<Rule>) {
    change({
      reminders: d.reminders.map((r, j) => (i === j ? { ...r, ...patch } : r)),
    });
  }
  const blank = (channel: Channel): Rule => ({
    channel,
    minutes: 60,
    template: 0,
    sender: 0,
    revision: 1,
  });
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const start = eventISO(wall, d.zone);
    if (!start)
      return fail(
        t(
          "Choose an unambiguous local time. Check daylight saving.",
          "Bu saat geçersiz veya iki kez yaşanıyor. Başka bir saat seçin.",
        ),
      );
    lock(true);
    fail("");
    try {
      await send("", {
        ...d,
        start,
        venue: d.mode === "online" ? "" : d.venue,
        meeting: d.mode === "onsite" ? "" : d.meeting,
      });
      done(d.id);
    } catch {
      fail(
        t(
          "Event could not be saved. Check the form, schedule, template and latest revision.",
          "Kaydedilemedi. Formu, tarihi, şablonu ve güncel sürümü kontrol edin.",
        ),
      );
    } finally {
      lock(false);
    }
  }
  const tz = Array.from(
    new Set([
      d.zone,
      "UTC",
      "Europe/Istanbul",
      ...Intl.supportedValuesOf("timeZone"),
    ]),
  );
  return (
    <form className="ev-edit" onSubmit={submit}>
      <header>
        <h2>
          {s
            ? t("Edit event", "Etkinliği düzenle")
            : t("New event", "Yeni etkinlik")}
        </h2>
        <button type="button" onClick={close} aria-label={t("Close", "Kapat")}>
          <X />
        </button>
      </header>
      <section className="ev-basics">
        <h3><Video />{t("Event details", "Etkinlik bilgileri")}</h3>
        <div className="ev-grid">
          <label>
            {t("Type", "Tür")}
            <select
              value={d.kind}
              onChange={(e) => change({ kind: e.target.value })}
            >
              <option value="webinar">{t("Webinar", "Webinar")}</option>
              <option value="event">{t("Event", "Etkinlik")}</option>
            </select>
          </label>
          <label>
            {t("Visibility", "Durum")}
            <select
              value={d.status}
              onChange={(e) => change({ status: e.target.value })}
            >
              <option value="draft">{t("Draft", "Taslak")}</option>
              <option value="published">{t("Published", "Yayında")}</option>
              <option value="cancelled">{t("Cancelled", "İptal")}</option>
            </select>
          </label>
        </div>
        <label>
          {t("Topic", "Konu")}
          <input
            required
            minLength={2}
            maxLength={105}
            value={d.title}
            onChange={(e) => change({ title: e.target.value })}
          />
        </label>
        <label>
          {t("Description", "Açıklama")}
          <textarea
            rows={4}
            required
            maxLength={5000}
            value={d.description}
            onChange={(e) => change({ description: e.target.value })}
          />
        </label>
        <div className="ev-grid">
          <label>
            {t("Branch", "Şube")}
            <select
              disabled={!!s}
              required
              value={d.branchId || ""}
              onChange={(e) =>
                change({ branchId: +e.target.value, responsible: 0, pipelineId: null })
              }
            >
              <option value="">—</option>
              {team?.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("Organizer", "Sorumlu")}
            <select
              required
              value={d.responsible || ""}
              onChange={(e) => change({ responsible: +e.target.value })}
            >
              <option value="">—</option>
              {team?.people
                .filter(
                  (p) => p.branchId === d.branchId || p.role === "super_admin",
                )
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <div className="ev-board">
          <label>
            <span><Workflow />{t("Primary Workspace · Pipelines", "Ana çalışma alanı · Pipelines")}</span>
            <select
              disabled={!d.branchId || pipelines.isLoading}
              value={d.pipelineId === undefined ? "keep" : d.pipelineId ?? ""}
              onChange={e => change({ pipelineId: e.target.value || null })}
            >
              {d.pipelineId === undefined && (
                <option value="keep">{t("Keep unavailable link", "Erişilemeyen bağlantıyı koru")}</option>
              )}
              <option value="">{!d.branchId ? t("Choose a branch first", "Önce şube seçin")
                : pipelines.isLoading ? t("Loading…", "Yükleniyor…")
                : t("No linked pipeline", "Pipeline bağlama")}</option>
              {missing && <option value={d.pipelineId!} disabled>{s?.pipeline?.name ?? t("Unavailable", "Erişilemiyor")}</option>}
              {boards.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          {pipelines.isError ? (
            <div role="alert">{t("Could not load pipelines.", "Pipeline listesi yüklenemedi.")}{" "}
              <button type="button" onClick={() => void pipelines.refetch()}>{t("Try again", "Yeniden dene")}</button>
            </div>
          ) : pipelines.isSuccess && !boards.length && <small>{t("No available pipelines in this branch.", "Bu şubede seçilebilir Pipeline yok.")}</small>}
          <small>{t("Optional. Manage embed routing in Connected Sources. RSVP responses stay in the event pipeline.",
            "İsteğe bağlı. Embed yönlendirmesini Connected Sources üzerinden yönetin. Katılım yanıtları etkinliğin kendi Pipeline’ında kalır.")}</small>
        </div>
        <h4>{t("Who can see it?", "Kimler görebilir?")}</h4>
        <div className="ev-row">
          {roles.map((role, i) => (
            <label className="ev-check" key={role}>
              <input
                type="checkbox"
                checked={d.audiences.includes(role)}
                onChange={(e) =>
                  change({
                    audiences: e.target.checked
                      ? [...d.audiences, role]
                      : d.audiences.filter((x) => x !== role),
                  })
                }
              />
              {
                [
                  t("Agents", "Acenteler"),
                  t("Sub-agents", "Alt acenteler"),
                  t("Students", "Öğrenciler"),
                  t("Staff", "Personel"),
                ][i]
              }
            </label>
          ))}
        </div>
      </section>
      <section>
        <h3><CalendarDays />{t("Time & place", "Tarih ve yer")}</h3>
        <div className="ev-grid">
          <label>
            {t("Starts", "Başlangıç")}
            <input
              type="datetime-local"
              required
              value={wall}
              onChange={(e) => time(e.target.value)}
            />
          </label>
          <label>
            {t("Time zone", "Saat dilimi")}
            <select
              value={d.zone}
              onChange={(e) => change({ zone: e.target.value })}
            >
              {tz.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            {t("Duration in minutes", "Süre (dakika)")}
            <input
              type="number"
              required
              min={1}
              max={1440}
              value={d.duration || ""}
              onChange={(e) => change({ duration: +e.target.value })}
            />
          </label>
          <label>
            {t("Format", "Katılım şekli")}
            <select
              value={d.mode}
              onChange={(e) => change({ mode: e.target.value })}
            >
              <option value="online">{t("Online", "Çevrim içi")}</option>
              <option value="onsite">{t("In person", "Yüz yüze")}</option>
              <option value="hybrid">{t("Hybrid", "Hibrit")}</option>
            </select>
          </label>
          {d.mode !== "online" && (
            <label>
              {t("Venue", "Yer")}
              <input
                required
                maxLength={300}
                value={d.venue}
                onChange={(e) => change({ venue: e.target.value })}
              />
            </label>
          )}
          {d.mode !== "onsite" && (
            <label>
              {t("Meeting URL", "Toplantı bağlantısı")}
              <input
                type="url"
                required
                pattern="https://.*"
                maxLength={1500}
                value={d.meeting}
                onChange={(e) => change({ meeting: e.target.value })}
              />
            </label>
          )}
        </div>
      </section>
      <section>
        <h3><ImagePlus />{t("Cover & social artwork", "Kapak ve paylaşım görselleri")}</h3>
        <div className="ev-grid">
          {d.media.map((value, i) => (
            <div key={i}>
              <label>
                {i
                  ? t("Social image ", "Sosyal medya ") + i
                  : t("Cover", "Kapak")}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  disabled={busy}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    e.target.value = "";
                    lock(true);
                    fail("");
                    try {
                      const media = [...d.media];
                      media[i] = await imageData(file);
                      change({ media });
                    } catch {
                      fail(
                        t(
                          "Choose a smaller JPG, PNG or WebP (max 8 MB).",
                          "Daha küçük JPG, PNG veya WebP seçin (en fazla 8 MB).",
                        ),
                      );
                    } finally {
                      lock(false);
                    }
                  }}
                />
              </label>
              {value !== null && (
                <div className="ev-row">
                  <img
                    width={114}
                    alt=""
                    src={typeof value === "number" ? src(s!, value) : value}
                  />
                  <button
                    type="button"
                    onClick={() =>
                      change({
                        media: d.media.map((x, j) => (i === j ? null : x)),
                      })
                    }
                  >
                    {t("Remove", "Kaldır")}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
      <section className="ev-reminders">
        <h3><Bell />{t("Automatic reminders", "Otomatik hatırlatmalar")}</h3>
        <p>
          {t(
            "Only people who RSVP yes and opt in will receive reminders. Pick approved templates from Pipelines.",
            "Yalnızca katılacağını bildirip izin verenler hatırlatma alır. Pipelines içindeki onaylı şablonları seçin.",
          )}
        </p>
        {d.reminders.map((r, i) => {
          const o = options?.[r.channel];
          return (
            <fieldset key={i} className="ev-grid">
              <label>
                {t("Channel", "Kanal")}
                <select
                  value={r.channel}
                  onChange={(e) => rule(i, blank(e.target.value as Channel))}
                >
                  <option value="email">{t("Email", "E-posta")}</option>
                  <option value="whatsapp">WhatsApp</option>
                </select>
              </label>
              <label>
                {t("Minutes before start", "Kaç dakika önce")}
                <input
                  type="number"
                  min={1}
                  max={43200}
                  required
                  value={r.minutes || ""}
                  onChange={(e) => rule(i, { minutes: +e.target.value })}
                />
              </label>
              <label>
                {t("Approved template", "Onaylı şablon")}
                <select
                  value={r.template || ""}
                  required
                  onChange={(e) => rule(i, { template: +e.target.value })}
                >
                  <option value="">—</option>
                  {o?.templates.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} · {x.language} {x.subject}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("Sender", "Gönderici")}
                <select
                  value={r.sender || ""}
                  required
                  onChange={(e) =>
                    rule(i, {
                      sender: +e.target.value,
                      revision:
                        o?.accounts.find((x) => x.id === +e.target.value)
                          ?.revision ?? 1,
                    })
                  }
                >
                  <option value="">—</option>
                  {o?.accounts.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.displayName}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                {!o?.deliveryEnabled &&
                  t(
                    "Sending disabled in this environment.",
                    "Bu ortamda gönderim kapalı.",
                  )}{" "}
                {o &&
                  (!o.templates.length || !o.accounts.length) &&
                  t(
                    "Approved template or sender missing.",
                    "Onaylı şablon veya gönderici eksik.",
                  )}
              </small>
              <button
                type="button"
                onClick={() =>
                  change({ reminders: d.reminders.filter((_, j) => i !== j) })
                }
              >
                {t("Remove rule", "Kuralı kaldır")}
              </button>
            </fieldset>
          );
        })}
        <button
          type="button"
          disabled={d.reminders.length >= 8}
          onClick={() =>
            change({ reminders: [...d.reminders, blank("email")] })
          }
        >
          <Plus />
          {t("Add reminder", "Hatırlatma ekle")}
        </button>
      </section>
      <footer className="ev-row">
        {error && <p role="alert">{error}</p>}
        <button type="button" disabled={busy} onClick={close}>{t("Cancel", "Vazgeç")}</button>
        <button className="primary" disabled={busy || !d.audiences.length}>
          {busy ? t("Saving…", "Kaydediliyor…") : t("Save event", "Etkinliği kaydet")}
        </button>
      </footer>
    </form>
  );
}

function ClockText({ s, t }: { s: Item; t: Txt }) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const delta = Math.ceil((Date.parse(s.start) - now) / 1000);
  return (
    <span className="ev-time">
      <Clock />
      {s.status === "cancelled"
        ? t("Cancelled", "İptal")
        : s.status === "draft"
          ? t("Draft", "Taslak")
          : delta <= 0
            ? delta <= -60 * s.duration
              ? t("Ended", "Sona erdi")
              : t("In progress", "Devam ediyor")
            : Math.floor(delta / 86400) +
              t("d ", "g ") +
              [
                Math.floor(delta / 3600) % 24,
                Math.floor(delta / 60) % 60,
                delta % 60,
              ]
                .map((n) => String(n).padStart(2, "0"))
                .join(":")}
    </span>
  );
}
function Cover({ s, t }: { s: Item; t: Txt }) {
  return (
    <div className="ev-cover">
      {s.slots.includes(0) ? (
        <img src={src(s, 0)} alt="" loading="lazy" />
      ) : (
        <div aria-hidden className="ev-graphic">
          <i />
          <i />
          <i />
          <b>F&S</b>
        </div>
      )}
      <ClockText s={s} t={t} />
    </div>
  );
}

function Stats({ s, t }: { s: Item; t: Txt }) {
  const { lang } = useI18n();
  const pct = (n: number, s: Item) =>
    s.yes + s.no
      ? (n / (s.yes + s.no)).toLocaleString(lang, {
          style: "percent",
          maximumFractionDigits: 1,
        })
      : "—";
  return (
    <div className="ev-stats">
      <span>
        {t("Going", "Katılacak")}
        <b>
          {s.yes} · {pct(s.yes, s)}
        </b>
      </span>
      <span>
        {t("Not going", "Katılmayacak")}
        <b>
          {s.no} · {pct(s.no, s)}
        </b>
      </span>
      <span>
        {t("Attended", "Katıldı")}
        <b>{s.attended}</b>
      </span>
    </div>
  );
}
function Detail({
  s,
  t,
  admin,
  lang,
  edit,
  refresh,
}: {
  s: Item;
  t: Txt;
  admin: boolean;
  lang: string;
  edit: () => void;
  refresh: () => void;
}) {
  const [email, em] = useState(!!s.mine?.email),
    [wa, wat] = useState(!!s.mine?.whatsapp),
    [note, msg] = useState(""),
    [busy, lock] = useState(false);
  const url = (area: string) =>
    location.origin + "/" + area + "/events?id=" + s.id;
  async function update(path: string, body: unknown) {
    lock(true);
    msg("");
    try {
      await send("/" + s.id + "/" + path, body);
      msg(t("Saved", "Kaydedildi"));
      refresh();
    } catch {
      msg(
        t(
          "Not saved. Check access and refresh the event.",
          "Kaydedilemedi. Erişiminizi kontrol edip etkinliği yenileyin.",
        ),
      );
    } finally {
      lock(false);
    }
  }
  const live = s.status === "published",
    future = Date.parse(s.start) > Date.now();
  return (
    <div className="ev-detail">
      <article>
        <Cover s={s} t={t} />
        <section className="ev-body">
          <small>
            {s.kind === "webinar"
              ? t("Webinar", "Webinar")
              : t("Event", "Etkinlik")}{" "}
            ·{" "}
            {s.mode === "onsite"
              ? t("In person", "Yüz yüze")
              : s.mode === "hybrid"
                ? t("Hybrid", "Hibrit")
                : t("Online", "Çevrim içi")}
          </small>
          <h1>{s.title}</h1>
          <p className="ev-description">{s.description}</p>
          {s.slots.some((i) => i > 0) && (
            <>
              <h3>
                <Share2 />
                {t("Share artwork", "Paylaşım görselleri")}
              </h3>
              <div className="ev-social">
                {s.slots
                  .filter((i) => i > 0)
                  .map((i) => (
                    <a
                      key={i}
                      href={src(s, i)}
                      download={"event-" + i + ".webp"}
                    >
                      <img alt={s.title} src={src(s, i)} />
                      <Download />
                      {t("Download", "İndir")}
                    </a>
                  ))}
              </div>
            </>
          )}
        </section>
      </article>
      <aside>
        <section>
          <h3>
            <CalendarDays />
            {t("Event details", "Etkinlik bilgileri")}
          </h3>
          <strong>{fmt(s, lang)}</strong>
          <p>
            {s.duration} {t("minutes", "dakika")}
          </p>
          {s.venue && (
            <p>
              <MapPin />
              {s.venue}
            </p>
          )}
          {s.meeting && live && (
            <a
              className="primary"
              target="_blank"
              rel="noopener noreferrer"
              href={s.meeting}
            >
              <Video />
              {t("Join meeting", "Toplantıya katıl")}
            </a>
          )}
          {s.status !== "draft" && (
            <a href={calendarLink(s, location.href)} download="event.ics">
              <CalendarPlus />
              {t("Save to calendar", "Takvime ekle")}
            </a>
          )}
        </section>
        {!admin && live && (
          <section>
            <h3>{t("Will you attend?", "Katılacak mısınız?")}</h3>
            {s.mine && (
              <b>
                {s.mine.answer
                  ? t("You’re going", "Katılacaksınız")
                  : t("You declined", "Katılmayacaksınız")}
              </b>
            )}
            {future && (
              <>
                {s.channels.includes("email") && (
                  <label className="ev-check">
                    <input
                      type="checkbox"
                      checked={email}
                      onChange={(e) => em(e.target.checked)}
                    />
                    {t("Email reminders", "E-posta hatırlatmaları")}
                  </label>
                )}
                {s.channels.includes("whatsapp") && (
                  <label className="ev-check">
                    <input
                      type="checkbox"
                      checked={wa}
                      onChange={(e) => wat(e.target.checked)}
                    />
                    {t("WhatsApp reminders", "WhatsApp hatırlatmaları")}
                  </label>
                )}
                {[true, false].map((answer) => (
                  <button
                    key={String(answer)}
                    aria-pressed={s.mine?.answer === answer}
                    disabled={busy}
                    className={answer ? "primary" : ""}
                    onClick={() =>
                      update("answer", {
                        answer,
                        email,
                        whatsapp: wa,
                        revision: s.revision,
                      })
                    }
                  >
                    {answer
                      ? t("I’ll attend", "Katılacağım")
                      : t("I can’t attend", "Katılmayacağım")}
                  </button>
                ))}
                <small>
                  {t(
                    "You may change your response until the start.",
                    "Başlangıca kadar yanıtınızı değiştirebilirsiniz.",
                  )}
                </small>
              </>
            )}
          </section>
        )}
        {admin && (
          <section>
            <button className="primary" onClick={edit}>
              {t("Edit or reschedule", "Düzenle veya ertele")}
            </button>
            {s.pipeline && (
              <a className="ev-board-link" href={"/staff/pipelines?pipeline=" + s.pipeline.id}>
                <Workflow /><span>{t("Linked pipeline", "Bağlı Pipeline")} · {s.pipeline.name}</span><ArrowRight />
              </a>
            )}
            {s.pipelineUnavailable && <small>{t("Linked pipeline unavailable", "Bağlı Pipeline erişilemiyor")}</small>}
            <a href={"/staff/pipelines?pipeline=" + s.id}>
              {t("RSVP pipeline & bulk messages", "Katılım Pipeline’ı ve toplu mesajlar")}
              <ArrowRight />
            </a>
            {s.status !== "draft" &&
              s.audiences.some((x) => x === "agent" || x === "sub_agent") && (
                <button
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(url("agent"));
                      msg(
                        t("Agency link copied", "Acente bağlantısı kopyalandı"),
                      );
                    } catch {
                      msg(url("agent"));
                    }
                  }}
                >
                  <Copy />
                  {t("Copy agency link", "Acente bağlantısını kopyala")}
                </button>
              )}
            {s.jobs.map((j) => (
              <small key={j.state + j.channel}>
                {j.channel} · {j.state} · {j.count}
              </small>
            ))}
          </section>
        )}
        {note && <p role="status">{note}</p>}
      </aside>
      {admin && (
        <section className="ev-results">
          <h3>{t("Responses & attendance", "Yanıtlar ve katılım")}</h3>
          <Stats s={s} t={t} />
          <small>
            {t(
              "Percentages use all responses. Mark attendance from the start of the event.",
              "Oranlar tüm yanıtları kapsar. Gerçek katılım etkinlik başlayınca işaretlenir.",
            )}
          </small>
          {s.replies.map((r) => (
            <div className="ev-person" key={r.userId}>
              <b>{r.name}</b>
              <span>
                {r.answer
                  ? t("Going", "Katılacak")
                  : t("Not going", "Katılmayacak")}
              </span>
              <select
                aria-label={t("Attendance", "Katılım") + " " + r.name}
                value={String(r.attended)}
                disabled={!live || future || busy}
                onChange={(e) =>
                  update("attendance", {
                    userId: r.userId,
                    attended:
                      e.target.value === "null"
                        ? null
                        : e.target.value === "true",
                  })
                }
              >
                <option value="null">{t("Unmarked", "İşaretlenmedi")}</option>
                <option value="true">{t("Present", "Katıldı")}</option>
                <option value="false">{t("Absent", "Katılmadı")}</option>
              </select>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
export default function Webinars() {
  const { lang } = useI18n(),
    t: Txt = (a, b) => translateUi(lang, a, b);
  const [id, choose] = useState(
      () => new URLSearchParams(location.search).get("id") || "",
    ),
    [editing, edit] = useState(false),
    [month, selectMonth] = useState("");
  const qc = useQueryClient();
  const { data, isError, refetch } = useQuery({
    queryKey: ["webinars", id],
    queryFn: () =>
      get<{ admin: boolean; events: Item[] }>(
        "/api/webinars" + (id ? "/" + encodeURIComponent(id) : ""),
      ),
    retry: false,
    refetchOnWindowFocus: !editing,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["webinars"] });
  };
  function show(value: string) {
    history.replaceState(
      null,
      "",
      location.pathname + (value ? "?id=" + value : ""),
    );
    choose(value);
    edit(false);
    refresh();
  }
  const s = id ? data?.events[0] : undefined;
  const events =
    data?.events.filter((x) =>
      month ? localTime(x.start, x.zone).startsWith(month) : true,
    ) ?? [];
  const upcoming = events.filter(
    (x) => Date.parse(x.start) + x.duration * 60000 > Date.now(),
  );
  const previous = events.filter((x) => !upcoming.includes(x)).reverse();
  return (
    <main className={data?.admin ? "webinars ev-admin" : "webinars"}>
      {id && !editing && (
        <button onClick={() => show("")}>
          <ArrowLeft />
          {t("All events", "Tüm etkinlikler")}
        </button>
      )}
      {isError ? (
        <section role="alert">
          {t(
            "Events unavailable. Check the invitation and signed-in account.",
            "Etkinlik bulunamadı. Daveti ve giriş yaptığınız hesabı kontrol edin.",
          )}
          <button onClick={() => void refetch()}>
            {t("Try again", "Yeniden dene")}
          </button>
        </section>
      ) : !data ? (
        <p role="status">{t("Loading events…", "Etkinlikler yükleniyor…")}</p>
      ) : editing && data.admin ? (
        <Editor t={t} s={s} close={() => edit(false)} done={show} />
      ) : s ? (
        <Detail
          key={s.id}
          s={s}
          admin={data.admin}
          t={t}
          lang={lang}
          edit={() => edit(true)}
          refresh={refresh}
        />
      ) : (
        <>
          <header>
            <div>
              <h1>{t("Webinars & Events", "Webinar ve etkinlikler")}</h1>
              <p>
                {t(
                  "Schedules are shown in each event’s local time.",
                  "Saatler etkinliğin kendi saat dilimine göre gösterilir.",
                )}
              </p>
            </div>
            <div className="ev-row">
              <input
                aria-label={t("Month", "Ay")}
                type="month"
                value={month}
                onChange={(e) => selectMonth(e.target.value)}
              />
              {month && (
                <button onClick={() => selectMonth("")}>
                  {t("All", "Tümü")}
                </button>
              )}
              {data.admin && (
                <button className="primary" onClick={() => edit(true)}>
                  <Plus />
                  {t("New event", "Yeni etkinlik")}
                </button>
              )}
            </div>
          </header>
          {!events.length && (
            <section>
              <CalendarDays />
              {t(
                "No events scheduled here yet.",
                "Henüz planlanan bir etkinlik yok.",
              )}
            </section>
          )}
          {[upcoming, previous].map(
            (list, index) =>
              list.length > 0 && (
                <div key={index}>
                  <h3>
                    {index
                      ? t("Past events", "Geçmiş etkinlikler")
                      : t("Upcoming", "Yaklaşanlar")}
                  </h3>
                  <div className="ev-cards">
                    {list.map((x) => (
                      <article key={x.id}>
                        <Cover s={x} t={t} />
                        <div className="ev-body">
                          {data.admin && <span className="ev-state" data-state={x.status}>
                            {x.status === "published" ? t("Published", "Yayında") : x.status === "draft" ? t("Draft", "Taslak") : t("Cancelled", "İptal")}
                          </span>}
                          <small>
                            {x.kind === "webinar"
                              ? t("Webinar", "Webinar")
                              : t("Event", "Etkinlik")}{" "}
                            ·{" "}
                            {x.mode === "onsite"
                              ? t("In person", "Yüz yüze")
                              : x.mode === "hybrid"
                                ? t("Hybrid", "Hibrit")
                                : t("Online", "Çevrim içi")}
                          </small>
                          <h2>{x.title}</h2>
                          <p>{fmt(x, lang)}</p>
                          {data.admin ? (
                            <Stats s={x} t={t} />
                          ) : (
                            x.mine && (
                              <strong>
                                {x.mine.answer
                                  ? t("Going", "Katılacağım")
                                  : t("Not going", "Katılmayacağım")}
                              </strong>
                            )
                          )}
                          <button onClick={() => show(x.id)}>
                            {t("View details", "Ayrıntıları gör")}
                            <ArrowRight />
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              ),
          )}
        </>
      )}
    </main>
  );
}
