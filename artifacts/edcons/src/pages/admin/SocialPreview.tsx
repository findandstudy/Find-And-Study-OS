import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useState } from "react";
export type PreviewData = {
  caption: string | null;
  preview_assets: { id: string | null; kind: string; name: string }[];
  campaign_key?: string | null;
  account_name?: string;
  channel?: string | null;
  copy_locale?: string | null;
  channels?: string[];
  provider?: string;
  channel_copy?: Record<string, string>;
  variants?: Array<{ channel: string; text: string }> | null;
  time_zone?: string | null;
  content_kind?: string;
};
import { names } from "./socialChannelPlan";
const platforms: Record<string,string> = {...names,meta:"Meta"};

export function SocialPreview({
  item,
  label,
  when,
  open = false,
}: {
  item: PreviewData;
  label: string;
  tr: boolean;
  when?: string | null;
  open?: boolean;
}) {
  const { lang } = useUiLanguage();
  const [show, setShow] = useState(open);
  const [selection, select] = useState("");
  // Display the approved ad creative if there is one. A scheduled row carries its frozen override.
  const options = item.variants?.length
    ? item.variants
    : (item.channels?.length
        ? [...item.channels,...Object.keys(item.channel_copy??{}).filter(key=>key.includes(':') && item.channels?.includes(key.split(':')[0]))]
        : [item.channel ?? item.provider ?? ""]
      ).map((channel) => ({
        channel,
        text: item.channel_copy?.[channel] ?? item.caption,
      }));
  const { channel:variant, text } =
    options.find((x) => x.channel === selection) ?? options[0];
  const [channel,locale]=variant.split(":");
  const portrait =
    ["REEL", "STORY"].includes(item.content_kind ?? "") || channel === "tiktok";
  const mediaFirst = portrait || ["youtube", "instagram"].includes(channel);
  const zone = item.time_zone ?? "UTC";
  const copy = (
    <p dir="auto" className={channel==="blog" ? "whitespace-pre-wrap px-5 py-4 font-serif leading-relaxed" : "whitespace-pre-wrap px-4 py-3"}>
      {text || translateUi(lang, "No caption")}
    </p>
  );
  const account = item.account_name || label;
  return (
    <details
      className="mt-3 w-full min-w-0 max-w-md text-sm [overflow-wrap:anywhere]"
      open={show}
      onToggle={(e) => setShow(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium text-primary">
        {translateUi(lang, "Preview")} · {label}
      </summary>
      {show && (
        <div className="mt-3">
          {options.length > 1 && (
            <div className="mb-2 flex flex-wrap gap-1">
              {options.map((o) => (
                <button
                  type="button"
                  className="rounded-full border px-3 py-1 text-xs aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                  key={o.channel}
                  onClick={() => select(o.channel)}
                  aria-pressed={variant === o.channel}
                >
                  {platforms[o.channel.split(":")[0]] ?? o.channel} {o.channel.split(":")[1]}
                </button>
              ))}
            </div>
          )}
          <article
            aria-label={translateUi(lang, "Preview")}
            data-channel={channel} className="overflow-hidden rounded-xl border bg-background shadow-sm"
          >
            <header className="flex items-center gap-3 px-4 pt-3 pb-2">
              <span
                aria-hidden
                className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 font-semibold text-primary"
              >
                {Array.from(account)[0]?.toLocaleUpperCase(lang)}
              </span>
              <div className="min-w-0">
                <p dir="auto" className="font-semibold">
                  {account}
                </p>
                <div className="text-xs text-muted-foreground">
                  {platforms[channel] ?? channel} {locale ?? item.copy_locale}
                  {when && (
                    <time dateTime={when}>
                      {" "}
                      ·{" "}
                      {new Date(when).toLocaleString(lang, {
                        timeZone: zone,
                        timeZoneName: "short",
                      })}
                    </time>
                  )}
                </div>
              </div>
            </header>
            {!mediaFirst && copy}
            <div className="grid gap-1">
              {item.preview_assets?.map((a, i) => {
                if (!a.id)
                  return (
                    <p key={i} className="px-4 text-destructive" role="alert">
                      {translateUi(lang, "Media unavailable")}
                    </p>
                  );
                const url = "/api/social/media/" + a.id + "/content";
                const style =
                  "mx-auto w-full object-contain " +
                  (portrait ? "aspect-[9/16] max-h-[28rem]" : channel==="youtube" ? "aspect-video" : channel==="instagram" ? "aspect-square" : "max-h-96");
                return (
                  <figure key={a.id} className="bg-muted/40">
                    {a.kind === "video" ? (
                      <video
                        aria-label={a.name}
                        controls
                        preload="metadata"
                        className={style}
                        src={url}
                      />
                    ) : (
                      <img
                        className={style}
                        loading="lazy"
                        alt={a.name}
                        src={url}
                      />
                    )}
                    <figcaption
                      className="px-4 py-1 text-xs text-muted-foreground"
                      dir="auto"
                    >
                      {a.name}
                    </figcaption>
                  </figure>
                );
              })}
            </div>
            {mediaFirst && copy}
            {item.campaign_key && (
              <footer className="border-t px-4 py-2 text-xs text-muted-foreground">
                {translateUi(lang, "Campaign")} · {item.campaign_key}
              </footer>
            )}
          </article>
        </div>
      )}
    </details>
  );
}
