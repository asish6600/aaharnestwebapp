import { useEffect, useState } from "react";
import { useLocation, Link } from "react-router-dom";
import { Loader2, ShieldCheck, KeyRound, Smartphone, Lock, Copy, CheckCircle2, Circle, Fingerprint } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { sapi, apiError } from "@/studio/api";
import { useStudio } from "@/studio/auth";
import { OtpInput, Field, btnPrimary } from "@/studio/ui";

const HERO = "https://images.unsplash.com/photo-1610348725531-843dff563e2c?auto=format&fit=crop&w=1200&q=80";

export const POLICY = [
  [(p) => p.length >= 12, "At least 12 characters"],
  [(p) => /[a-z]/.test(p), "A lowercase letter"],
  [(p) => /[A-Z]/.test(p), "An uppercase letter"],
  [(p) => /[0-9]/.test(p), "A number"],
  [(p) => /[^A-Za-z0-9]/.test(p), "A symbol"],
];

function AuthFrame({ children }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <div className="relative hidden overflow-hidden bg-[#0D1F17] lg:block">
        <img src={HERO} alt="Fresh organic harvest" className="absolute inset-0 h-full w-full object-cover opacity-25" />
        <div className="st-grain absolute inset-0" />
        <div className="relative flex h-full flex-col justify-between p-12 text-[#F4F8F5]">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#1A3A2C] text-[#4ADE80]"><ShieldCheck className="h-5 w-5" /></div>
            <div><div className="st-serif text-[19px] font-semibold">AaharNest</div><div className="text-[10.5px] font-semibold uppercase tracking-[0.22em] text-[#8EA699]">Admin Studio</div></div>
          </div>
          <div className="max-w-md">
            <h1 className="st-serif text-[42px] font-semibold leading-[1.08]">The back office of an honest organic store.</h1>
            <p className="mt-4 text-[14.5px] leading-relaxed text-[#B9CBC0]">Restricted to authorised AaharNest staff. Every action is permission-checked on the server and written to a tamper-evident audit trail.</p>
          </div>
          <div className="grid grid-cols-3 gap-3 text-[12px]">
            {[[Lock, "Password + authenticator app"], [Fingerprint, "Role-based permissions"], [KeyRound, "Sessions expire when idle"]].map(([I, t]) => (
              <div key={t} className="rounded-xl border border-[#214233] bg-[#10231B]/80 p-3"><I className="mb-2 h-4 w-4 text-[#4ADE80]" />{t}</div>
            ))}
          </div>
        </div>
      </div>
      <div className="flex items-center justify-center px-5 py-12">
        <div className="w-full max-w-[420px]">{children}</div>
      </div>
    </div>
  );
}

function Heading({ icon: I, title, desc }) {
  return (
    <div className="mb-7">
      <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-[#EAF3EF] text-[#1B4D3E]"><I className="h-5 w-5" /></div>
      <h2 className="st-serif text-[28px] font-semibold leading-tight">{title}</h2>
      {desc && <p className="mt-2 text-[13.5px] leading-relaxed text-[#4B5E53]">{desc}</p>}
    </div>
  );
}

function Err({ msg, testid }) {
  if (!msg) return null;
  return <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[13px] text-[#991B1B]" data-testid={testid} role="alert">{msg}</div>;
}

function Credentials({ onStage }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [forgot, setForgot] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const { data } = await sapi.post("/studio/auth/login", { email, password });
      onStage(data, password);
    } catch (ex) { setErr(apiError(ex, "Sign-in failed.")); } finally { setBusy(false); }
  };
  const sendReset = async () => {
    if (!email) { setErr("Enter your staff email first."); return; }
    try { const { data } = await sapi.post("/studio/auth/password/forgot", { email }); toast.success(data.message); setForgot(false); }
    catch (ex) { setErr(apiError(ex)); }
  };
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="studio-login-form">
      <Heading icon={Lock} title="Staff sign in" desc="Use your Admin Studio staff account. Customer accounts can't sign in here." />
      <Field label="Work email"><Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} data-testid="studio-login-email" className="h-11" /></Field>
      <Field label="Password"><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} data-testid="studio-login-password" className="h-11" /></Field>
      <Err msg={err} testid="studio-login-error" />
      <Button type="submit" disabled={busy} className={`h-11 w-full ${btnPrimary}`} data-testid="studio-login-submit">{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Continue</Button>
      <div className="flex items-center justify-between text-[12.5px]">
        <button type="button" onClick={() => (forgot ? sendReset() : setForgot(true))} className="font-semibold text-[#1B4D3E] hover:underline" data-testid="forgot-password-button">
          {forgot ? "Email me a reset link" : "Forgot password?"}
        </button>
        <span className="text-[#6B7D72]">Protected by MFA</span>
      </div>
    </form>
  );
}

function MfaVerify({ onStage }) {
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async (e) => {
    e?.preventDefault();
    setBusy(true); setErr("");
    try {
      const { data } = await sapi.post("/studio/auth/mfa/verify", useRecovery ? { recovery_code: recovery } : { code });
      onStage(data);
    } catch (ex) { setErr(apiError(ex)); setCode(""); if (ex?.response?.status === 401) onStage(null); } finally { setBusy(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (code.length === 6 && !useRecovery) submit(); }, [code]);
  return (
    <form onSubmit={submit} className="space-y-5" data-testid="studio-mfa-form">
      <Heading icon={Smartphone} title="Two-step verification" desc="Enter the 6-digit code from your authenticator app." />
      {useRecovery
        ? <Field label="Recovery code"><Input value={recovery} onChange={(e) => setRecovery(e.target.value)} placeholder="XXXX-XXXX-XXXX" className="st-mono h-11 uppercase" data-testid="studio-recovery-input" /></Field>
        : <OtpInput value={code} onChange={setCode} testid="studio-mfa-otp" />}
      <Err msg={err} testid="studio-mfa-error" />
      <Button type="submit" disabled={busy || (useRecovery ? recovery.length < 8 : code.length !== 6)} className={`h-11 w-full ${btnPrimary}`} data-testid="studio-mfa-submit">
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Verify and continue
      </Button>
      <button type="button" className="text-[12.5px] font-semibold text-[#1B4D3E] hover:underline" onClick={() => { setUseRecovery((v) => !v); setErr(""); }} data-testid="toggle-recovery-code">
        {useRecovery ? "Use authenticator code instead" : "Lost your phone? Use a recovery code"}
      </button>
    </form>
  );
}

export function PasswordFields({ value, onChange, email, testid = "new-password" }) {
  const [confirm, setConfirm] = useState("");
  const local = (email || "").split("@")[0].toLowerCase();
  const checks = [...POLICY.map(([f, l]) => [f(value), l]), [!(local.length >= 4 && value.toLowerCase().includes(local)), "Doesn't contain your email name"]];
  const ok = checks.every(([c]) => c) && value === confirm;
  return { ok, confirm, el: (
    <div className="space-y-3">
      <Field label="New password"><Input type="password" autoComplete="new-password" value={value} onChange={(e) => onChange(e.target.value)} data-testid={testid} className="h-11" /></Field>
      <Field label="Confirm new password"><Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} data-testid={`${testid}-confirm`} className="h-11" /></Field>
      <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]" data-testid="password-policy">
        {checks.map(([c, l]) => <li key={l} className={`flex items-center gap-1.5 ${c ? "text-[#15803D]" : "text-[#6B7D72]"}`}>{c ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Circle className="h-3.5 w-3.5" />}{l}</li>)}
        <li className={`flex items-center gap-1.5 ${value && value === confirm ? "text-[#15803D]" : "text-[#6B7D72]"}`}>{value && value === confirm ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Circle className="h-3.5 w-3.5" />}Passwords match</li>
      </ul>
    </div>
  ) };
}

function ChangePassword({ onStage, currentHint, email }) {
  const [current, setCurrent] = useState(currentHint || "");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const f = PasswordFields({ value: pw, onChange: setPw, email });
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr("");
    try { const { data } = await sapi.post("/studio/auth/password/change", { current_password: current, new_password: pw }); toast.success("Password updated"); onStage(data); }
    catch (ex) { setErr(apiError(ex)); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="studio-password-change-form">
      <Heading icon={KeyRound} title="Set a stronger password" desc="Your password must meet the staff security policy before you can continue. Other sessions will be signed out." />
      {!currentHint && <Field label="Current password"><Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} data-testid="current-password" className="h-11" /></Field>}
      {f.el}
      <Err msg={err} testid="password-change-error" />
      <Button type="submit" disabled={busy || !f.ok || !current} className={`h-11 w-full ${btnPrimary}`} data-testid="password-change-submit">{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Update password</Button>
    </form>
  );
}

function MfaSetup({ onStage }) {
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [codes, setCodes] = useState(null);
  const [done, setDone] = useState(null);
  useEffect(() => { sapi.post("/studio/auth/mfa/setup").then((r) => setSetup(r.data)).catch((e) => setErr(apiError(e))); }, []);
  const enable = async () => {
    setBusy(true); setErr("");
    try { const { data } = await sapi.post("/studio/auth/mfa/enable", { code }); setCodes(data.recovery_codes); setDone(data); }
    catch (ex) { setErr(apiError(ex)); setCode(""); } finally { setBusy(false); }
  };
  if (codes) {
    return (
      <div className="space-y-5" data-testid="recovery-codes-panel">
        <Heading icon={ShieldCheck} title="Save your recovery codes" desc="Each code works once if you lose your phone. Store them offline (password manager or printed). They won't be shown again." />
        <div className="grid grid-cols-2 gap-2 rounded-xl border border-[#E5EBE6] bg-[#F8FAF7] p-4" data-testid="recovery-codes-list">
          {codes.map((c) => <div key={c} className="st-mono rounded-md bg-white px-3 py-1.5 text-center text-[13px] font-medium">{c}</div>)}
        </div>
        <Button variant="outline" className="w-full" onClick={() => { navigator.clipboard?.writeText(codes.join("\n")); toast.success("Copied"); }} data-testid="copy-recovery-codes"><Copy className="mr-2 h-4 w-4" />Copy codes</Button>
        <Button className={`h-11 w-full ${btnPrimary}`} onClick={() => onStage(done)} data-testid="recovery-codes-continue">I've saved them — open the Studio</Button>
      </div>
    );
  }
  return (
    <div className="space-y-5" data-testid="studio-mfa-setup">
      <Heading icon={Smartphone} title="Set up your authenticator" desc="MFA is mandatory for all staff. Scan this QR code with Google Authenticator, Microsoft Authenticator or Authy, then enter the 6-digit code." />
      <div className="flex items-center gap-5 rounded-xl border border-[#E5EBE6] bg-white p-4">
        {setup ? <img src={setup.qr_data_url} alt="Authenticator QR code" className="h-36 w-36 rounded-md" data-testid="mfa-qr-image" /> : <div className="flex h-36 w-36 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin" /></div>}
        <div className="min-w-0 text-[12px] text-[#4B5E53]">
          <div className="mb-1 font-semibold text-[#22352B]">Can't scan? Enter this key:</div>
          <div className="st-mono break-all rounded-md bg-[#F2F6F3] px-2 py-1.5 text-[12px] text-[#121E17]" data-testid="mfa-manual-secret">{setup?.secret || "…"}</div>
        </div>
      </div>
      <OtpInput value={code} onChange={setCode} testid="mfa-enrol-otp" />
      <Err msg={err} testid="mfa-setup-error" />
      <Button disabled={busy || code.length !== 6 || !setup} onClick={enable} className={`h-11 w-full ${btnPrimary}`} data-testid="mfa-enable-submit">{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Turn on two-step verification</Button>
    </div>
  );
}

export function LoginFlow({ onDone }) {
  const { session, apply } = useStudio();
  const [lastPw, setLastPw] = useState("");
  const stage = session?.stage;
  const onStage = (data, pw) => {
    if (pw) setLastPw(pw);
    apply(data);
    if (data?.stage === "full") onDone();
  };
  return (
    <AuthFrame>
      {!stage && <Credentials onStage={onStage} />}
      {stage === "mfa" && <MfaVerify onStage={onStage} />}
      {stage === "password_change" && <ChangePassword onStage={onStage} currentHint={lastPw} email={session?.staff?.email} />}
      {stage === "mfa_setup" && <MfaSetup onStage={onStage} />}
      {stage && (
        <button className="mt-6 text-[12.5px] text-[#6B7D72] hover:text-[#B91C1C]" onClick={() => sapi.post("/studio/auth/logout").finally(() => apply(null))} data-testid="cancel-signin">
          Cancel and sign in as someone else
        </button>
      )}
    </AuthFrame>
  );
}

export function ResetPassword() {
  const token = new URLSearchParams(useLocation().search).get("token") || "";
  const [pw, setPw] = useState("");
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState(false);
  const f = PasswordFields({ value: pw, onChange: setPw });
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const payload = useRecovery ? { token, new_password: pw, recovery_code: recoveryCode } : { token, new_password: pw, code };
      await sapi.post("/studio/auth/password/reset", payload);
      setOk(true);
    } catch (ex) { setErr(apiError(ex)); } finally { setBusy(false); }
  };
  return (
    <AuthFrame>
      {ok ? (
        <div data-testid="reset-success"><Heading icon={CheckCircle2} title="Password updated" desc="All sessions were signed out. Sign in with your new password." /><Link to="/login" className="font-semibold text-[#1B4D3E] underline">Go to sign in</Link></div>
      ) : (
        <form onSubmit={submit} className="space-y-4" data-testid="reset-password-form">
          <Heading icon={KeyRound} title="Reset your password" desc="For your security, you also need a code from your authenticator app or a recovery code." />
          {f.el}
          {useRecovery ? (
            <Field label="Recovery code"><Input value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value)} placeholder="XXXX-XXXX" className="st-mono h-11" data-testid="reset-recovery-code" /></Field>
          ) : (
            <Field label="Authenticator code"><OtpInput value={code} onChange={setCode} autoFocus={false} testid="reset-otp" /></Field>
          )}
          <button type="button" onClick={() => setUseRecovery((v) => !v)} className="text-[12.5px] font-semibold text-[#1B4D3E] underline" data-testid="reset-toggle-recovery">
            {useRecovery ? "Use 6-digit authenticator code instead" : "Lost authenticator? Use a recovery code"}
          </button>
          <Err msg={err} testid="reset-error" />
          <Button type="submit" disabled={busy || !f.ok || !token} className={`h-11 w-full ${btnPrimary}`} data-testid="reset-submit">Reset password</Button>
        </form>
      )}
    </AuthFrame>
  );
}
