import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useState } from "react";
export type PreviewData = {
  caption: string | null;
  preview_assets: { id: string | null; kind: string; name: string }[];
  campaign_key?: string | null;
};

export function SocialPreview({
  item,
  label,
  tr,
  when,
  open = false,
}: {
  item: PreviewData;
  label: string;
  tr: boolean;
  when?: string | null;
  open?: boolean;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const [show, setShow] = useState(open);
  return (
    <details
      className="mt-3 max-w-md rounded-xl border bg-background p-3 text-sm"
      open={show}
      onToggle={(e) => setShow(e.currentTarget.open)}
    >
      <summary className="cursor-pointer break-words font-medium text-primary">
        {translateUi(uiLanguage, "Preview", "Önizleme")} · {label}
      </summary>
      {show && (
        <div className="mt-3 space-y-2 [overflow-wrap:anywhere]">
          {when && (
            <time className="block text-xs text-muted-foreground">
              {new Date(when).toLocaleString(uiLanguage, {
                timeZone: "UTC",
                timeZoneName: "short",
              })}
            </time>
          )}
          {item.campaign_key && <b>{item.campaign_key}</b>}
          <div className="grid gap-1">
            {item.preview_assets?.map((a, i) => {
              const url = "/api/social/media/" + a.id + "/content";
              if (!a.id)
                return (
                  <span key={i} role="alert">
                    {translateUi(
                      uiLanguage,
                      "Media unavailable",
                      "Medya bulunamadı",
                    )}
                  </span>
                );
              return (
                <figure key={a.id}>
                  {a.kind === "video" ? (
                    <video
                      controls
                      preload="metadata"
                      className="max-h-96 w-full"
                      src={url}
                    />
                  ) : (
                    <img
                      className="max-h-96 w-full rounded-lg object-contain"
                      loading="lazy"
                      alt={a.name}
                      src={url}
                    />
                  )}
                  <figcaption className="text-xs text-muted-foreground">
                    {a.name}
                  </figcaption>
                </figure>
              );
            })}
          </div>
          <p className="whitespace-pre-wrap">
            {item.caption || translateUi(uiLanguage, "No caption", "Metin yok")}
          </p>
        </div>
      )}
    </details>
  );
}
