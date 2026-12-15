import { AccountPasswordForm } from "@/components/AccountPasswordForm";
import { StudentPortalAvatar } from "@/components/StudentPortalAvatar";
import { GpaInput } from "@/components/GpaInput";
import { ExamScoreInput } from "@/components/ExamScoreInput";
import { StudentDocumentIntake } from "@/components/StudentDocumentIntake";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useAuth } from "@/hooks/use-auth";
import { customFetch } from "@workspace/api-client-react";
import { uploadAndFinalizeObject } from "@/lib/finalizeObjectUpload";
import { toLatinUpper } from "@/lib/textTransform";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { useI18n } from "@/hooks/use-i18n";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  User, Globe, Shield, Save, Check, GraduationCap,
  Loader2, FileText, MapPin, Phone, Mail, Calendar, Camera,
  BookOpen, Languages, Award, Upload, FolderOpen, Download,
  CheckCircle2, X, AlertTriangle,
} from "lucide-react";
import { CountryFlag } from "@/components/CountryFlag";
import { PhoneInput } from "@/components/ui/phone-input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { StudentDocChecklist } from "@/components/StudentDocChecklist";
import { performLogout } from "@/lib/logout";
import { SYSTEM_LANGUAGE_OPTIONS } from "@/lib/i18n";

const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";

const DOC_TYPES = [
  { key: "passport" },
  { key: "diploma" },
  { key: "transcript" },
  { key: "photo" },
  { key: "language_certificate" },
  { key: "cv" },
  { key: "motivation_letter" },
  { key: "recommendation" },
  { key: "other" },
];

const LANGUAGES = SYSTEM_LANGUAGE_OPTIONS;

export function StudentProfile() {
  return <StudentAccountPage section="profile" />;
}

export function StudentDocuments() {
  return <StudentAccountPage section="documents" />;
}

export default function StudentAccount() {
  return <StudentAccountPage section="settings" />;
}

function StudentAccountPage({ section }: { section: "profile" | "documents" | "settings" }) {
  const { user, hasPermission } = useAuth(true);
  const { t, lang, dir, setLang } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [form, setForm] = useState({ firstName: "", lastName: "", phone: "" });
  const [saving, setSaving] = useState(false);
  const [savingLanguage, setSavingLanguage] = useState(false);
  const languageSaveLock = useRef(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const emptyStudentForm = {
    nationality: "", dateOfBirth: "",
    passportNumber: "", passportIssueDate: "", passportExpiry: "",
    motherName: "", fatherName: "", address: "",
    highSchool: "", universityBachelor: "", universityMaster: "",
    graduationYear: "", gpa: "", languageScore: "",
  };
  const [studentForm, updateStudentForm] = useState(emptyStudentForm);
  const studentEditRevision = useRef(0);
  const studentFormDirty = useRef(false);
  const studentBaseVersion = useRef<string | null | undefined>(undefined);
  function setStudentForm(value: React.SetStateAction<typeof emptyStudentForm>) {
    studentFormDirty.current = true;
    studentEditRevision.current++;
    updateStudentForm(value);
  }
  const [savingStudent, setSavingStudent] = useState(false);
  const studentSaveLock = useRef(false);

  useEffect(() => {
    if (user) {
      setForm({
        firstName: user.firstName || "",
        lastName:  user.lastName  || "",
        phone:     (user as any).phone || "",
      });
    }
  }, [user]);

  useEffect(() => {
    studentFormDirty.current = false;
    studentBaseVersion.current = undefined;
    studentEditRevision.current++;
    updateStudentForm(emptyStudentForm);
  }, [user?.id]);

  const { data: studentProfile, isLoading: profileLoading, isFetching: profileFetching, isError: profileError, isSuccess: profileReady, refetch: retryProfile } = useQuery<any>({
    queryKey: ["student-me", user?.id],
    enabled: !!user,
    retry: false,
    placeholderData: undefined, // Never show another account's previous query data.
    queryFn: async () => {
      try {
        return await customFetch("/api/students/me");
      } catch (error) {
        // A missing profile may be created by the first save. A failed read
        // must never become an empty editable record that overwrites old data.
        if ((error as { status?: number })?.status === 404) return null;
        throw error;
      }
    },
  });

  const { data: countriesResp } = useQuery({
    queryKey: ["all-countries-nationality"],
    queryFn: async () => customFetch("/api/countries?limit=500"),
    staleTime: 5 * 60_000,
  });
  const nationalityOptions = ((countriesResp as any)?.data ?? []).map((c: any) => ({
    value: c.name,
    label: c.name,
    icon: c.code ? <CountryFlag code={c.code} size="sm" /> : undefined,
  }));

  useEffect(() => {
    if (profileReady && !studentFormDirty.current) {
      studentBaseVersion.current = studentProfile === null ? null : studentProfile?.profileVersion;
    }
    if (studentProfile && !studentFormDirty.current) {
      updateStudentForm({
        nationality: studentProfile.nationality || "",
        dateOfBirth: studentProfile.dateOfBirth || "",
        passportNumber: studentProfile.passportNumber || "",
        passportIssueDate: studentProfile.passportIssueDate || "",
        passportExpiry: studentProfile.passportExpiry || "",
        motherName: studentProfile.motherName || "",
        fatherName: studentProfile.fatherName || "",
        address: studentProfile.address || "",
        highSchool: studentProfile.highSchool || "",
        universityBachelor: studentProfile.universityBachelor || "",
        universityMaster: studentProfile.universityMaster || "",
        graduationYear: studentProfile.graduationYear ? String(studentProfile.graduationYear) : "",
        gpa: studentProfile.gpa || "",
        languageScore: studentProfile.languageScore || "",
      });
    }
  }, [studentProfile, profileReady]);

  async function handleSaveProfile() {
    if (!user) return;
    setSaving(true);
    try {
      await customFetch(`/api/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: form.firstName,
          lastName:  form.lastName,
          phone:     form.phone || undefined,
        }),
      });
      await qc.invalidateQueries({ queryKey: ["/api/auth/me"] });
      toast({ title: t("account.toastProfileUpdated"), description: t("account.toastProfileUpdatedDesc") });
    } catch (err: any) {
      toast({ title: t("account.toastError"), description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveLang(code: string) {
    if (!user || languageSaveLock.current || code === lang) return;
    languageSaveLock.current = true;
    setSavingLanguage(true);
    try {
      await customFetch(`/api/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language: code }),
      });
      // Do not present an unsaved preference as persistent. Keep the current
      // language throughout a failed request; allow the same option to retry.
      if (!await setLang(code as any)) throw new Error(t("common.error"));
      await qc.invalidateQueries({ queryKey: ["/api/auth/me"] });
    } catch (error) {
      toast({ title: t("common.saveFailed"), description: error instanceof Error ? error.message : t("common.error"), variant: "destructive" });
    } finally {
      languageSaveLock.current = false;
      setSavingLanguage(false);
    }
  }

  async function handleSaveStudentInfo() {
    if (!user || studentSaveLock.current || savingStudent || !profileReady || profileError || profileFetching || studentBaseVersion.current === undefined) return;
    studentSaveLock.current = true;
    const savedRevision = studentEditRevision.current;
    setSavingStudent(true);
    try {
      const saved = await customFetch<any>("/api/students/me", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...studentForm,
          expectedProfileVersion: studentBaseVersion.current,
          graduationYear: studentForm.graduationYear ? parseInt(studentForm.graduationYear, 10) : null,
        }),
      });
      studentBaseVersion.current = saved.profileVersion;
      // Keep edits made while the request was in flight. Only a successful
      // save of this exact draft lets a fresh server read replace the form.
      if (studentEditRevision.current === savedRevision) studentFormDirty.current = false;
      await qc.invalidateQueries({ queryKey: ["student-me", user.id] });
      toast({ title: t("account.toastStudentUpdated"), description: t("account.toastStudentUpdatedDesc") });
    } catch (err: any) {
      toast({ title: t("account.toastError"), description: err.message, variant: "destructive" });
    } finally {
      studentSaveLock.current = false;
      setSavingStudent(false);
    }
  }

  async function handleAvatarUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    if (!file.type.startsWith("image/")) {
      toast({ title: t("account.toastInvalidFile"), description: t("account.toastInvalidFileDesc"), variant: "destructive" });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: t("account.toastFileTooLarge"), description: t("account.toastFileTooLargeDesc"), variant: "destructive" });
      return;
    }
    setUploadingAvatar(true);
    try {
      const { uploadURL, objectPath } = await customFetch<{ uploadURL: string; objectPath: string }>("/api/storage/uploads/request-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: `avatar-${user.id}-${Date.now()}.${file.name.split(".").pop()}`, size: file.size, contentType: file.type }),
      });
      const uploadRes = await uploadAndFinalizeObject(uploadURL, objectPath, { body: file, headers: { "Content-Type": file.type } });
      if (!uploadRes.ok) throw new Error(t("account.errUploadImageFailed"));
      const avatarUrl = `/api/storage/objects/${objectPath.replace(/^\/objects\//, "")}`;
      await customFetch(`/api/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarUrl }),
      });
      await qc.invalidateQueries({ queryKey: ["/api/auth/me"] });
      toast({ title: t("account.toastPhotoUpdated"), description: t("account.toastPhotoUpdatedDesc") });
    } catch (err: any) {
      toast({ title: t("account.toastError"), description: err.message, variant: "destructive" });
    } finally {
      setUploadingAvatar(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  const initials = `${user?.firstName?.[0] || ""}${user?.lastName?.[0] || user?.email?.[0] || "?"}`.toUpperCase();

  return (
      <div className="mx-auto w-full min-w-0 max-w-7xl space-y-6">
        <div>
          <h1 className="text-2xl font-display font-bold text-foreground">{section === "profile" ? t("studentNavigation.myProfile") : section === "documents" ? t("account.myDocuments") : t("dashboard.settings")}</h1>
          {section === "profile" && <p className="text-muted-foreground text-sm mt-1">{t("account.personalDetails")} · {t("account.education")}</p>}
        </div>

        {section === "profile" && <div className="space-y-6">

          {/* ── Profile ── */}
          <section>
            <Card className="border-none shadow-lg shadow-black/5 p-6">
              <h2 className="font-display font-bold text-lg mb-6">{t("account.personalInformation")}</h2>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleAvatarUpload}
                className="hidden"
              />
              <div className="flex items-center gap-5 mb-8 p-5 rounded-2xl bg-gradient-to-r from-primary/5 to-accent/5 border border-primary/10">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingAvatar}
                  aria-label={t("docTypes.photograph")}
                  className="relative w-20 h-20 rounded-2xl overflow-hidden shrink-0 group cursor-pointer"
                >
                  {user && <StudentPortalAvatar
                    userId={user.id}
                    avatarUrl={user.avatarUrl}
                    canReadPhoto={user.role === "student" && hasPermission("documents.view") && hasPermission("documents.download")}
                    className="w-full h-full object-cover"
                  >
                    <div className="w-full h-full bg-gradient-to-tr from-primary to-accent flex items-center justify-center text-white font-display font-bold text-2xl shadow-lg">
                      {initials}
                    </div>
                  </StudentPortalAvatar>}
                  <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity rounded-2xl">
                    {uploadingAvatar ? (
                      <Loader2 className="w-6 h-6 text-white animate-spin" />
                    ) : (
                      <Camera className="w-6 h-6 text-white" />
                    )}
                  </div>
                </button>
                <div>
                  <p className="font-display font-bold text-lg text-foreground">{user?.firstName} {user?.lastName}</p>
                  <p className="text-muted-foreground text-sm">{user?.email}</p>
                  <Badge className="bg-green-500/10 text-green-600 border-green-200 text-xs mt-2">{t("account.studentBadge")}</Badge>
                </div>
              </div>
              <div className="grid sm:grid-cols-2 gap-5">
                <div className="space-y-1.5">
                  <Label>{t("account.firstName")}</Label>
                  <Input value={form.firstName} onChange={e => setForm(f => ({ ...f, firstName: toLatinUpper(e.target.value) }))} className="rounded-xl uppercase" />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("account.lastName")}</Label>
                  <Input value={form.lastName} onChange={e => setForm(f => ({ ...f, lastName: toLatinUpper(e.target.value) }))} className="rounded-xl uppercase" />
                </div>
                <div className="sm:col-span-2 space-y-1.5">
                  <Label className="flex items-center gap-1.5"><Mail className="w-3.5 h-3.5" /> {t("account.emailLabel")}</Label>
                  <Input type="email" value={user?.email || ""} disabled className="rounded-xl bg-secondary/40 text-muted-foreground" />
                  <p className="text-xs text-muted-foreground">{t("account.emailManaged")}</p>
                </div>
                <div className="sm:col-span-2 space-y-1.5">
                  <Label className="flex items-center gap-1.5"><Phone className="w-3.5 h-3.5" /> {t("account.phoneLabel")}</Label>
                  <PhoneInput value={form.phone} onChange={phone => setForm(f => ({ ...f, phone }))} />
                </div>
              </div>
              <Button onClick={handleSaveProfile} disabled={saving} className="mt-6 rounded-xl gap-2 px-8">
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                {t("account.saveChanges")}
              </Button>
            </Card>
          </section>

          {/* ── Student Info ── */}
          <section>
            <Card className="border-none shadow-lg shadow-black/5 p-6" data-testid="student-record">
              <h2 className="font-display font-bold text-lg mb-6">{t("account.studentRecord")}</h2>
              {profileLoading ? (
                <div className="space-y-3">
                  {[...Array(5)].map((_, i) => <div key={i} className="h-10 bg-secondary animate-pulse rounded-xl" />)}
                </div>
              ) : profileError ? (
                <div role="alert" className="space-y-3">
                  <p>{t("common.error")}</p>
                  <Button variant="outline" onClick={() => void retryProfile()} disabled={profileFetching}>{t("common.retry")}</Button>
                </div>
              ) : profileReady ? (
                <div className="space-y-6">
                  <div>
                    <p className="text-sm font-semibold text-muted-foreground mb-3 flex items-center gap-1.5">
                      <User className="w-3.5 h-3.5" /> {t("account.personalDetails")}
                    </p>
                    <div className="grid sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label>{t("account.nationality")}</Label>
                        <SearchableSelect
                          value={studentForm.nationality}
                          onValueChange={v => setStudentForm(f => ({ ...f, nationality: v }))}
                          options={nationalityOptions}
                          placeholder={t("account.selectCountry")}
                          className="rounded-xl"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t("account.dateOfBirth")}</Label>
                        <Input type="date" value={studentForm.dateOfBirth} onChange={e => setStudentForm(f => ({ ...f, dateOfBirth: e.target.value }))} className="rounded-xl" />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t("account.motherName")}</Label>
                        <Input value={studentForm.motherName} onChange={e => setStudentForm(f => ({ ...f, motherName: toLatinUpper(e.target.value) }))} placeholder={t("account.motherNamePlaceholder")} className="rounded-xl uppercase" />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t("account.fatherName")}</Label>
                        <Input value={studentForm.fatherName} onChange={e => setStudentForm(f => ({ ...f, fatherName: toLatinUpper(e.target.value) }))} placeholder={t("account.fatherNamePlaceholder")} className="rounded-xl uppercase" />
                      </div>
                      <div className="sm:col-span-2 space-y-1.5">
                        <Label className="flex items-center gap-1.5"><MapPin className="w-3.5 h-3.5" /> {t("account.address")}</Label>
                        <Textarea value={studentForm.address} onChange={e => setStudentForm(f => ({ ...f, address: e.target.value }))} placeholder={t("account.addressPlaceholder")} className="rounded-xl resize-none" rows={2} />
                      </div>
                    </div>
                  </div>

                  <hr className="border-border/40" />

                  <div>
                    <p className="text-sm font-semibold text-muted-foreground mb-3 flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5" /> {t("account.passportInformation")}
                    </p>
                    <div className="grid sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <Label>{t("account.passportNumber")}</Label>
                        <Input value={studentForm.passportNumber} onChange={e => setStudentForm(f => ({ ...f, passportNumber: e.target.value }))} placeholder={t("account.passportNumberPlaceholder")} className="rounded-xl" />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t("account.issueDate")}</Label>
                        <Input type="date" value={studentForm.passportIssueDate} onChange={e => setStudentForm(f => ({ ...f, passportIssueDate: e.target.value }))} className="rounded-xl" />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t("account.expiryDate")}</Label>
                        <Input type="date" value={studentForm.passportExpiry} onChange={e => setStudentForm(f => ({ ...f, passportExpiry: e.target.value }))} className="rounded-xl" />
                      </div>
                    </div>
                  </div>

                  <hr className="border-border/40" />

                  <div>
                    <p className="text-sm font-semibold text-muted-foreground mb-3 flex items-center gap-1.5">
                      <GraduationCap className="w-3.5 h-3.5" /> {t("account.education")}
                    </p>
                    <div className="grid sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label>{t("account.highSchool")}</Label>
                        <Input value={studentForm.highSchool} onChange={e => setStudentForm(f => ({ ...f, highSchool: e.target.value }))} placeholder={t("account.highSchoolPlaceholder")} className="rounded-xl" />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t("account.graduationYear")}</Label>
                        <Input type="number" value={studentForm.graduationYear} onChange={e => setStudentForm(f => ({ ...f, graduationYear: e.target.value }))} placeholder={t("account.graduationYearPlaceholder")} className="rounded-xl" />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t("account.universityBachelor")}</Label>
                        <Input value={studentForm.universityBachelor} onChange={e => setStudentForm(f => ({ ...f, universityBachelor: e.target.value }))} placeholder={t("account.universityBachelorPlaceholder")} className="rounded-xl" />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t("account.universityMaster")}</Label>
                        <Input value={studentForm.universityMaster} onChange={e => setStudentForm(f => ({ ...f, universityMaster: e.target.value }))} placeholder={t("account.universityMasterPlaceholder")} className="rounded-xl" />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="flex items-center gap-1.5"><Award className="w-3.5 h-3.5" /> {t("account.gpa")}</Label>
                        <GpaInput value={studentForm.gpa} onChange={value=>setStudentForm(f=>({...f,gpa:value}))}/>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="flex items-center gap-1.5"><Languages className="w-3.5 h-3.5" /> {t("account.languageScore")}</Label>
                        <ExamScoreInput value={studentForm.languageScore} onChange={value=>setStudentForm(f=>({...f,languageScore:value}))}/>
                      </div>
                      <div className="space-y-1.5">
                        <p className="text-sm font-medium">{t("studentSat.title")}</p>
                        {studentProfile?.verifiedSat ? <Badge variant="secondary">{studentProfile.verifiedSat.total} / 1600</Badge> : <p className="text-sm text-muted-foreground">{t("studentSat.none")}</p>}
                      </div>
                    </div>
                  </div>

                  <Button onClick={handleSaveStudentInfo} disabled={savingStudent || profileFetching || !profileReady || profileError} className="rounded-xl gap-2 px-8">
                    {savingStudent ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {t("account.saveStudentInfo")}
                  </Button>
                </div>
              ) : null}
            </Card>
          </section>

        </div>}
        {section === "documents" && (profileError ? <div role="alert" className="space-y-3"><p>{t("common.error")}</p><Button variant="outline" onClick={() => void retryProfile()} disabled={profileFetching}>{t("common.retry")}</Button></div> : profileReady ? <StudentDocumentsTab user={user} studentProfile={studentProfile} /> : <p role="status">{t("common.loading")}</p>)}
        {section === "settings" && <Tabs defaultValue="language" dir={dir} className="min-w-0">
          <TabsList className="rounded-xl bg-secondary/50 p-1">
            <TabsTrigger value="language" className="rounded-lg gap-2"><Globe className="w-4 h-4" /> {t("account.languageTab")}</TabsTrigger>
            <TabsTrigger value="security" className="rounded-lg gap-2"><Shield className="w-4 h-4" /> {t("account.securityTab")}</TabsTrigger>
          </TabsList>

          {/* ── Language ── */}
          <TabsContent value="language" className="mt-6">
            <Card className="border-none shadow-lg shadow-black/5 p-6">
              <h2 className="font-display font-bold text-lg mb-6">{t("account.languagePreference")}</h2>
              {savingLanguage && <p role="status" className="text-sm text-muted-foreground mb-3">{t("common.saving")}</p>}
              <div className="grid sm:grid-cols-2 gap-3">
                {LANGUAGES.map(l => (
                  <button key={l.code} onClick={() => void handleSaveLang(l.code)} disabled={savingLanguage} aria-pressed={lang === l.code}
                    className={`flex items-center gap-4 p-4 rounded-xl border-2 text-left transition-all hover:border-primary/50
                      ${lang === l.code ? "border-primary bg-primary/5 shadow-sm shadow-primary/10" : "border-border hover:bg-secondary/30"}`}>
                    <CountryFlag code={l.country} size="xl" />
                    <div className="flex-1">
                      <p className="font-bold text-foreground">{l.label}</p>
                      <p className="text-xs text-muted-foreground">{l.code.toUpperCase()}</p>
                    </div>
                    {lang === l.code && <Check className="w-5 h-5 text-primary" />}
                  </button>
                ))}
              </div>
            </Card>
          </TabsContent>

          {/* ── Security ── */}
          <TabsContent value="security" className="mt-6">
            <Card className="border-none shadow-lg shadow-black/5 p-6">
              <h2 className="font-display font-bold text-lg mb-6">{t("account.securityTitle")}</h2>
              <div className="space-y-4">
                <AccountPasswordForm />
                <div className="p-5 rounded-xl border border-border/50 space-y-2">
                  <p className="font-semibold text-foreground">{t("account.accountDetails")}</p>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">{t("account.roleLabel")}</span>
                    <Badge className="bg-green-500/10 text-green-600 border-green-200 text-xs">{t("account.studentBadge")}</Badge>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">{t("account.accountId")}</span>
                    <span className="font-mono text-foreground">#{user?.id}</span>
                  </div>
                </div>
                <Button variant="outline" className="w-full rounded-xl text-destructive hover:bg-destructive/5 hover:border-destructive/30" onClick={() => void performLogout()}>
                  {t("account.signOut")}
                </Button>
              </div>
            </Card>
          </TabsContent>
        </Tabs>}
      </div>
  );
}

function PendingMissingDocRequests({ onUploadFor }: { onUploadFor: (row: any) => void }) {
  const { t } = useI18n();
  const { data: rows = [], isLoading } = useQuery<any[]>({
    queryKey: ["student-missing-docs"],
    queryFn: () => customFetch("/api/students/me/missing-docs"),
    staleTime: 30_000,
  });
  if (isLoading || !Array.isArray(rows) || rows.length === 0) return null;

  // Try to resolve a catalog doc-type key to its localized label;
  // fall back to a humanized version of the slug if the key is not
  // in the localized docTypes namespace.
  function localizeDocType(key: string) {
    const localized = t(`docTypes.${key}`);
    if (localized && localized !== `docTypes.${key}`) return localized;
    return key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  return (
    <div className="mb-5 rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
      <div className="flex items-center gap-2 mb-3">
        <AlertTriangle className="w-4 h-4 text-amber-600" />
        <h3 className="font-display font-bold text-base text-amber-900">{t("account.pendingRequests")}</h3>
        <span className="text-xs text-amber-700">({rows.length})</span>
      </div>
      <p className="text-xs text-amber-800 mb-3">
        {t("account.pendingRequestsDesc")}
      </p>
      <ul className="space-y-2">
        {rows.map((r) => {
          const responded = !!r.respondedAt;
          return (
          <li key={r.id} className="rounded-xl bg-white/70 border border-amber-200 px-3 py-2 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-semibold text-foreground">
                    {r.isCustom ? r.fileName : localizeDocType(r.fileName)}
                  </span>
                  <Badge variant={r.isCustom ? "secondary" : "outline"} className="text-[10px] h-4 px-1">
                    {r.isCustom ? t("account.badgeCustom") : t("account.badgeCatalog")}
                  </Badge>
                  {responded && (
                    <Badge variant="outline" className="text-[10px] h-4 px-1 border-blue-400 text-blue-700">
                      {t("account.badgeUploadedAwaiting")}
                    </Badge>
                  )}
                </div>
                {r.note && (
                  <p className="text-xs text-muted-foreground mt-1">{r.note}</p>
                )}
                <p className="text-[11px] text-muted-foreground mt-1">
                  {r.universityName ? `${r.universityName} • ` : ""}{r.programName || ""}
                  {r.stageLabel ? ` • ${r.stageLabel}` : ""}
                </p>
              </div>
              <Button
                size="sm"
                className="rounded-lg h-7 px-2 gap-1 text-xs shrink-0"
                onClick={() => onUploadFor(r)}
                disabled={responded}
                title={responded ? t("account.uploadActionPendingTitle") : undefined}
              >
                <Upload className="w-3 h-3" />
                {responded ? t("account.uploadActionPending") : t("account.uploadActionUpload")}
              </Button>
            </div>
          </li>
          );
        })}
      </ul>
    </div>
  );
}

function StudentDocumentsTab({ user, studentProfile }: { user: any; studentProfile: any }) {
  const { lang: uiLanguage } = useUiLanguage();
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadType, setUploadType] = useState("passport");
  const [reviewDocuments, setReviewDocuments] = useState<{id:number;name:string}[]>([]);
  const reviewRequests = useQuery<{data:{id:number;documentId:number;name:string}[]}>({
    queryKey:["student-document-review-requests",user?.id],
    queryFn:async()=>{
      const response=await customFetch<{data:{id:number;documentId:number;name:string}[]}>("/api/students/me/document-intake/requests");
      if(!Array.isArray(response?.data)||response.data.length>50||response.data.some(row=>!Number.isSafeInteger(row.id)||!Number.isSafeInteger(row.documentId)||typeof row.name!=="string"))throw new Error("INTAKE_UNAVAILABLE");
      return response;
    },enabled:!!studentProfile?.id,retry:false,
  });

  const { data: applicationsResp } = useQuery<any>({
    queryKey: ["student-applications-for-checklist"],
    queryFn: async () => customFetch(`${BASE_URL}/api/applications`),
    staleTime: 30_000,
  });
  const studentApplications: any[] = useMemo(() => {
    const list = (applicationsResp as any)?.data || applicationsResp || [];
    return Array.isArray(list) ? list : [];
  }, [applicationsResp]);
  const activeApp = useMemo(() => {
    const withProg = studentApplications.filter(a => a && a.programId);
    if (withProg.length === 0) return null;
    const sorted = [...withProg].sort((a, b) => {
      const ta = new Date(a.updatedAt || a.createdAt || 0).getTime();
      const tb = new Date(b.updatedAt || b.createdAt || 0).getTime();
      return tb - ta;
    });
    return sorted[0];
  }, [studentApplications]);

  const { data: documents = [], isLoading } = useQuery<any[]>({
    queryKey: ["student-documents"],
    enabled: !!user,
    queryFn: () => customFetch("/api/documents"),
  });

  const openedReviewLink = useRef("");
  useEffect(() => {
    const raw=new URLSearchParams(window.location.search).get("reviewDoc");
    if(!raw||!/^([1-9][0-9]*)$/.test(raw)||!Number.isSafeInteger(Number(raw))||!user?.id)return;
    const key=`${user.id}:${raw}`;
    if(openedReviewLink.current===key)return;
    const doc=documents.find(document=>document.id===Number(raw));
    if(!doc)return;
    openedReviewLink.current=key;
    setReviewDocuments([{id:doc.id,name:doc.name}]);setUploadOpen(true);
  },[documents,user?.id]);

  function openUpload() {
    setReviewDocuments([]);
    setUploadType("passport");
    const first = (user?.firstName ?? "").toLowerCase();
    const last = (user?.lastName ?? "").toLowerCase();
    setUploadOpen(true);
  }

  const [pendingForApplicationId, setPendingForApplicationId] = useState<number | null>(null);
  const [pendingForNoteId, setPendingForNoteId] = useState<number | null>(null);
  function openUploadForRequest(row: any) {
    setReviewDocuments([]);
    const first = (user?.firstName ?? "").toLowerCase();
    const last = (user?.lastName ?? "").toLowerCase();
    setPendingForApplicationId(typeof row?.applicationId === "number" ? row.applicationId : null);
    setPendingForNoteId(typeof row?.id === "number" ? row.id : null);
    if (row.isCustom) {
      setUploadType("other");
    } else {
      const type = String(row.fileName || "other");
      setUploadType(type);
    }
    setUploadOpen(true);
  }

  function buildDownloadFilename(type: string, firstName: string, lastName: string, mimeType: string) {
    const ext = mimeType.includes("pdf") ? "pdf" : mimeType.includes("png") ? "png" : "jpg";
    return `${type}-${firstName}-${lastName}.${ext}`.toLowerCase().replace(/\s+/g, "-");
  }

  const docCountText = documents.length === 1
    ? t("account.documentsCount_one", { count: documents.length })
    : t("account.documentsCount_other", { count: documents.length });

  return (
    <Card className="border-none shadow-lg shadow-black/5 p-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="font-display font-bold text-lg">{t("account.myDocuments")}</h2>
          <p className="text-sm text-muted-foreground mt-1">{docCountText}</p>
        </div>
        <Button size="sm" onClick={openUpload} className="rounded-xl gap-2" disabled={!studentProfile?.id}>
          <Upload className="w-4 h-4" />
          {t("account.uploadDocument")}
        </Button>
      </div>

      {!studentProfile?.id && (
        <div className="p-4 mb-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-800">
          {t("account.completeStudentInfoFirst")}
        </div>
      )}

      {studentProfile?.id && (
        <div className="mb-5">
          <StudentDocChecklist
            level={activeApp?.level ?? studentProfile.interestedLevel}
            documents={documents}
            compact={false}
            programId={activeApp?.programId ?? null}
          />
        </div>
      )}

      {studentProfile?.id && <PendingMissingDocRequests onUploadFor={openUploadForRequest} />}
      {!!reviewRequests.data?.data?.length && <section className="rounded-xl border p-4 mb-4 space-y-3" aria-label={t("studentIntake.review")}>
        <h3 className="font-semibold text-sm">{t("studentIntake.review")}</h3>
        <div className="max-h-60 overflow-y-auto space-y-3">{reviewRequests.data.data.map(request=><div key={request.id} className="flex flex-wrap gap-2 items-center justify-between text-sm">
          <span className="min-w-0 break-words">{request.name}</span>
          <Button size="sm" variant="outline" onClick={()=>{setReviewDocuments([{id:request.documentId,name:request.name}]);setUploadOpen(true);}}>{t("studentIntake.read")}</Button>
        </div>)}</div>
      </section>}
      {reviewRequests.isError && <div role="alert" className="mb-4 text-sm text-destructive">{t("studentIntake.unavailable")} <Button variant="outline" size="sm" onClick={()=>reviewRequests.refetch()}>{t("common.retry")}</Button></div>}

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map(i => <div key={i} className="h-14 bg-secondary animate-pulse rounded-xl" />)}
        </div>
      ) : documents.length === 0 ? (
        <div
          className="p-16 text-center text-muted-foreground cursor-pointer hover:bg-secondary/30 transition-colors rounded-2xl border-2 border-dashed"
          onClick={openUpload}
        >
          <Upload className="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">{t("account.noDocumentsYet")}</p>
          <p className="text-xs mt-1">{t("account.noDocumentsHint")}</p>
        </div>
      ) : (
        <div className="bg-card rounded-2xl border overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-secondary/50">
              <tr>
                <th className="text-left px-4 py-3 font-semibold text-foreground">{t("account.tableName")}</th>
                <th className="text-left px-4 py-3 font-semibold text-foreground">{t("account.tableType")}</th>
                <th className="text-left px-4 py-3 font-semibold text-foreground">{t("account.tableStatus")}</th>
                <th className="text-left px-4 py-3 font-semibold text-foreground">{t("account.tableUploaded")}</th>
                <th className="text-left px-4 py-3 font-semibold text-foreground">{t("account.tableFile")}</th>
              </tr>
            </thead>
            <tbody>
              {documents.map((doc: any) => {
                const dt = DOC_TYPES.find(d => d.key === doc.type);
                const typeLabel = dt ? t(`docTypes.${dt.key}`) : (doc.type?.replace(/_/g, " ") ?? "");
                return (
                <tr key={doc.id} className="border-t hover:bg-primary/5 transition-colors">
                  <td className="px-4 py-3 font-medium">{doc.name}</td>
                  <td className="px-4 py-3 text-muted-foreground">{typeLabel}</td>
                  <td className="px-4 py-3">
                    {["application/pdf","image/jpeg","image/png"].includes(doc.mimeType)&&<Button size="sm" variant="ghost" onClick={()=>{setReviewDocuments([{id:doc.id,name:doc.name}]);setUploadOpen(true);}}>{t("studentIntake.read")}</Button>}
                    <Badge className={`capitalize text-xs px-2 py-0.5 border-0 rounded-full ${
                      doc.status === "approved" ? "bg-green-500/10 text-green-600" :
                      doc.status === "rejected" ? "bg-red-500/10 text-red-600" :
                      "bg-secondary text-secondary-foreground"
                    }`}>
                      {doc.status}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {(() => { const d = new Date(doc.createdAt); return isNaN(d.getTime()) ? "—" : `${String(d.getDate()).padStart(2,"0")}.${String(d.getMonth()+1).padStart(2,"0")}.${d.getFullYear()}`; })()}
                  </td>
                  <td className="px-4 py-3">
                    {(doc.fileKey || doc.fileData || doc.fileUrl) && (
                      <button
                        onClick={() => {
                          const mimeType = doc.mimeType || "application/octet-stream";
                          const filename = buildDownloadFilename(doc.type, user?.firstName ?? "", user?.lastName ?? "", mimeType);
                          const link = document.createElement("a");
                          link.href = `${BASE_URL}/api/documents/${doc.id}/download`;
                          link.download = filename;
                          link.click();
                        }}
                        className="flex items-center gap-1.5 text-xs text-primary hover:text-primary/80 font-medium transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {t("account.downloadBtn")}
                      </button>
                    )}
                  </td>
                </tr>
              );})}
            </tbody>
          </table>
        </div>
      )}

      <StudentDocumentIntake open={uploadOpen} onClose={()=>{setUploadOpen(false);setPendingForApplicationId(null);setPendingForNoteId(null);setReviewDocuments([]);}} existingDocuments={reviewDocuments} initialType={uploadType} applicationId={pendingForApplicationId||undefined} noteId={pendingForNoteId||undefined} />

    </Card>
  );
}
