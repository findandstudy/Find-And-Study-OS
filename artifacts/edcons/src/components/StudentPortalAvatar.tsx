import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";

const base = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";
type Portrait = { userId: number; thumbnail: string | null };
type Props = {
  userId: number;
  avatarUrl?: string | null;
  canReadPhoto: boolean;
  className: string;
  children: ReactNode;
};

/** Keep application photos confined to the signed-in student's own portal.
 * An uploaded account avatar always takes precedence. Never request the PDF. */
export function StudentPortalAvatar({ userId, avatarUrl, canReadPhoto, className, children }: Props) {
  const useDocument = !avatarUrl && canReadPhoto;
  const { data, dataUpdatedAt, isSuccess } = useQuery({
    queryKey: ["student-me", userId, "avatar"],
    queryFn: ({ signal }) => customFetch<Portrait>("/api/students/me?view=avatar", { signal, cache: "no-store" }),
    enabled: useDocument,
    placeholderData: undefined,
    staleTime: 60_000,
    gcTime: 0,
    retry: false,
  });
  const path = useDocument && isSuccess && data?.userId === userId ? data.thumbnail : null;
  const src = avatarUrl || (path && /^\/api\/students\/[1-9]\d*\/photo\/thumbnail$/.test(path)
    ? `${base}${path}?v=${Math.floor(dataUpdatedAt / 1000)}` : null);
  const [failed, setFailed] = useState<string | null>(null);
  return src && src !== failed
    ? <img key={src} src={src} alt="" className={className} onError={() => setFailed(src)} />
    : <>{children}</>;
}
