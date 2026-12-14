import { useState, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Download, Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/hooks/use-i18n";

export type AuthenticatorPrompt = { step: "setup"; setupKey: string; uri: string } | { step: "verify" };
export type AuthenticatorMethod = "totp" | "recovery";

export function AuthenticatorStep({ prompt, busy, error, onVerify, onBack }: {
  prompt: AuthenticatorPrompt;
  busy: boolean;
  error: string;
  onVerify: (method: AuthenticatorMethod, code: string) => void;
  onBack: () => void;
}) {
  const { lang } = useI18n();
  const tr = lang === "tr";
  const [method, setMethod] = useState<AuthenticatorMethod>("totp");
  const [code, setCode] = useState("");
  const setup = prompt.step === "setup";
  const isRecovery = method === "recovery";
  const codeLabel = isRecovery ? (tr ? "Yedek kod" : "Recovery code")
    : (tr ? "Altı haneli kod" : "Six-digit code");

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    onVerify(method, code.trim());
    setCode("");
  }

  return <div className="space-y-5">
    <h2 className="text-2xl font-display font-bold">
      {setup ? (tr ? "Google Authenticator’ı bağla" : "Set up Google Authenticator")
        : (tr ? "İki adımlı doğrulama" : "Two-step verification")}
    </h2>
    {prompt.step === "setup" ? <>
      <p className="text-sm text-muted-foreground">
        {tr ? "QR kodu Google Authenticator ile okut. Ardından uygulamadaki kodu gir."
          : "Scan the QR code with Google Authenticator, then enter the code shown in the app."}
      </p>
      <p className="text-sm text-muted-foreground">
        {tr ? "Bu telefonda giriş yapıyorsan aşağıdaki kurulum anahtarını uygulamaya elle ekleyebilirsin. QR kodunu ve anahtarı kimseyle paylaşma."
          : "On this phone? Enter the setup key below in the app. Keep the QR code and key private."}
      </p>
      <div className="mx-auto w-fit rounded-xl bg-white p-3">
        <QRCodeSVG value={prompt.uri} size={192} level="M" marginSize={4}
          title={tr ? "Authenticator kurulum QR kodu" : "Authenticator setup QR code"} />
      </div>
      <details className="rounded-lg border px-3 py-2 text-sm">
        <summary className="cursor-pointer font-medium">{tr ? "Kurulum anahtarını elle gir" : "Enter the setup key manually"}</summary>
        <code dir="ltr" className="mt-2 block select-all break-all text-muted-foreground">{prompt.setupKey}</code>
      </details>
    </> : <p className="text-sm text-muted-foreground">
      {isRecovery ? (tr ? "Sakladığın yedek kodlardan birini gir." : "Enter one of your saved recovery codes.")
        : (tr ? "Authenticator uygulamasında gördüğün kodu gir." : "Enter the code shown in your authenticator app.")}
    </p>}
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="authenticator-code">{codeLabel}</Label>
        <Input id="authenticator-code" dir="ltr" autoFocus={!setup} autoComplete={isRecovery ? "off" : "one-time-code"}
          inputMode={isRecovery ? "text" : "numeric"} spellCheck={false}
          type={isRecovery ? "password" : "text"} maxLength={isRecovery ? 32 : 6} value={code}
          onChange={event => setCode(isRecovery ? event.target.value : event.target.value.replace(/\D/g, ""))}
          disabled={busy} required />
      </div>
      {error && <p role="alert" className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      <Button type="submit" className="w-full" size="lg"
        disabled={busy || (isRecovery ? !code.trim() : code.length !== 6)}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
        {tr ? "Doğrula ve giriş yap" : "Verify and sign in"}
      </Button>
      <div className="flex flex-wrap justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onBack}>
          {tr ? "Girişe dön" : "Back to sign in"}
        </Button>
        {!setup && <Button type="button" variant="ghost" size="sm" disabled={busy}
          onClick={() => { setCode(""); setMethod(isRecovery ? "totp" : "recovery"); }}>
          {isRecovery ? (tr ? "Authenticator kodu kullan" : "Use Authenticator")
            : (tr ? "Yedek kod kullan" : "Use a recovery code")}
        </Button>}
      </div>
    </form>
  </div>;
}

export function AuthenticatorRecoveryCodes({ codes, onContinue }: { codes: string[]; onContinue: () => void }) {
  const { lang } = useI18n();
  const tr = lang === "tr";
  function download() {
    const url = URL.createObjectURL(new Blob([codes.join("\n") + "\n"], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "find-and-study-staging-recovery-codes.txt";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <div className="space-y-5">
    <h2 className="text-2xl font-display font-bold">{tr ? "Yedek kodlarını sakla" : "Save your recovery codes"}</h2>
    <p className="text-sm text-muted-foreground">
      {tr ? "Telefonuna erişemezsen giriş için bir kod kullanabilirsin. Her kod tek kullanımlıktır. Bu ekran kodları bir kez gösterir."
        : "Use one code to sign in if you lose access to your phone. Each code works once. This screen shows them only once."}
    </p>
    <ul dir="ltr" className="grid grid-cols-1 gap-2 rounded-xl border bg-muted/50 p-3 sm:grid-cols-2">
      {codes.map(code => <li key={code} className="select-all text-center font-mono text-sm">{code}</li>)}
    </ul>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={download}><Download className="h-4 w-4" /> {tr ? "Kodları indir" : "Download codes"}</Button>
      <Button onClick={onContinue}>{tr ? "Kaydettim, devam et" : "I saved the codes"}</Button>
    </div>
  </div>;
}
