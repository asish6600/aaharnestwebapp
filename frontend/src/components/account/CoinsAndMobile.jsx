import { useEffect, useState } from "react";
import { Coins, Loader2, Phone, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import api, { inr, apiError } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";

const TYPE = {
  EARN_PENDING: "Pending reward", EARN_CREDIT: "Earned", REDEEM: "Used at checkout", REDEEM_REFUND: "Returned to wallet",
  EARN_REVERSAL: "Reversed (return)", EARN_PENDING_REDUCTION: "Pending reduced (return)", EXPIRY: "Expired", ADMIN_ADJUSTMENT: "Adjustment",
};

export function CoinsWallet() {
  const [w, setW] = useState(null);
  useEffect(() => { api.get("/me/coins").then((r) => setW(r.data)).catch(() => setW(false)); }, []);
  if (w === null) return <Loader2 className="h-5 w-5 animate-spin text-[#174B36]" />;
  if (!w) return <p className="text-sm text-[#65766B]">Coins are unavailable right now.</p>;
  const stats = [["Pending", w.pending], ["Lifetime earned", w.lifetime_earned], ["Lifetime used", w.lifetime_redeemed]];
  return (
    <div className="space-y-4" data-testid="coins-wallet">
      <div className="relative overflow-hidden rounded-[26px] bg-[#073B29] p-5 text-white shadow-[0_14px_32px_rgba(4,30,20,0.3)]">
        <div aria-hidden className="absolute -right-8 -top-8 h-32 w-32 rounded-full bg-[#E8B547]/15 blur-2xl" />
        <p className="flex items-center gap-1.5 text-[12px] font-700 uppercase tracking-[0.14em] text-[#E8B547]"><Coins className="h-4 w-4" />AaharNest Coins</p>
        <p className="mt-2 font-serif text-[40px] leading-none" data-testid="coins-balance">{w.balance}</p>
        <p className="mt-1 text-[13px] text-white/75">Worth {inr(Math.max(w.balance, 0) * w.coin_value)} · 1 coin = ₹{w.coin_value.toFixed(2)}</p>
        {w.balance < 0 && <p className="mt-2 text-[12px] text-[#FBE1DE]">A returned order reversed coins you'd already used; future earnings will clear this first.</p>}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {stats.map(([l, v]) => <div key={l} className="rounded-[18px] border border-white bg-[#FFFDF7] p-3 text-center"><p className="font-serif text-[22px] text-[#174B36]">{v}</p><p className="text-[11px] text-[#65766B]">{l}</p></div>)}
      </div>
      <p className="text-[12.5px] text-[#65766B]">Earn 2% back in coins on products when your order is delivered. Use coins for up to 10% of your products at checkout. Coins can't be cashed out or transferred.{w.expiry_days ? ` Coins expire after ${w.expiry_days} days.` : ""}</p>
      <div className="rounded-[22px] border border-white bg-[#FFFDF7] p-4" data-testid="coins-history">
        <p className="mb-2 font-700 text-[#172E24]">History</p>
        {w.transactions.length === 0 && <p className="text-sm text-[#65766B]">No coin activity yet. Your first order earns coins once it's delivered.</p>}
        <ul className="divide-y divide-[#DDE8D5]">
          {w.transactions.map((t) => (
            <li key={t.id} className="flex items-center justify-between py-2 text-[13px]">
              <span><span className="font-600 text-[#172E24]">{TYPE[t.type] || t.type}</span>{t.type === "EARN_PENDING" && t.status !== "PENDING" ? ` · ${t.status.toLowerCase()}` : ""}<br /><span className="text-[11.5px] text-[#65766B]">{t.order_number ? `Order ${t.order_number} · ` : ""}{new Date(t.at).toLocaleDateString("en-IN")}{t.reason ? ` · ${t.reason}` : ""}</span></span>
              <span className={`font-700 ${t.coins < 0 ? "text-[#9B2C1F]" : t.type === "EARN_PENDING" ? "text-[#65766B]" : "text-[#174B36]"}`}>{t.coins > 0 ? "+" : ""}{t.coins}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* Verify a mobile number by SMS code. Once verified it's locked (support can correct it). */
export function MobileVerifyCard() {
  const { user, refresh } = useAuth();
  const [mobile, setMobile] = useState("");
  const [sent, setSent] = useState(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  if (user?.mobile_verified) {
    return (
      <div className="flex items-center gap-3 rounded-[20px] border border-white bg-[#FFFDF7] p-4" data-testid="mobile-verified">
        <ShieldCheck className="h-6 w-6 text-[#174B36]" />
        <div><p className="font-700 text-[#172E24]">+91 {user.mobile}</p><p className="text-[12.5px] text-[#65766B]">Verified mobile number. To correct it, please contact support.</p></div>
      </div>
    );
  }
  const request = async () => {
    setBusy(true);
    try { const { data } = await api.post("/me/mobile/request", { mobile }); setSent(data); toast.success(`Code sent to ${data.masked}`); }
    catch (e) { toast.error(apiError(e)); } finally { setBusy(false); }
  };
  const verify = async () => {
    setBusy(true);
    try { await api.post("/me/mobile/verify", { code }); toast.success("Mobile number verified"); await refresh?.(); }
    catch (e) { toast.error(apiError(e)); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3 rounded-[20px] border border-white bg-[#FFFDF7] p-4" data-testid="mobile-verify-card">
      <p className="flex items-center gap-1.5 font-700 text-[#172E24]"><Phone className="h-4 w-4" />Verify your mobile number</p>
      <div className="flex gap-2">
        <input inputMode="numeric" placeholder="10-digit mobile" value={mobile} onChange={(e) => setMobile(e.target.value.replace(/\D/g, "").slice(0, 10))} className="an-input" data-testid="mobile-input" />
        <button onClick={request} disabled={busy || mobile.length !== 10} className="an-btn-primary shrink-0" data-testid="mobile-send-code">{sent ? "Resend" : "Send code"}</button>
      </div>
      {sent && (
        <div className="flex gap-2">
          <input inputMode="numeric" placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} className="an-input" data-testid="mobile-code-input" />
          <button onClick={verify} disabled={busy || code.length !== 6} className="an-btn-gold shrink-0" data-testid="mobile-verify-btn">Verify</button>
        </div>
      )}
    </div>
  );
}
