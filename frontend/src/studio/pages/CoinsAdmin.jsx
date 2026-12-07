import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { sapi, apiError } from "@/studio/api";
import { PageHeader, Panel, Field, ConfirmDialog, btnPrimary } from "@/studio/ui";

export default function CoinsAdmin() {
  const qc = useQueryClient();
  const { data: cfg } = useQuery({ queryKey: ["studio", "coins-cfg"], queryFn: () => sapi.get("/studio/coins/config").then((r) => r.data) });
  const { data: rec, refetch: recheck } = useQuery({ queryKey: ["studio", "coins-rec"], queryFn: () => sapi.get("/studio/coins/reconcile").then((r) => r.data) });
  const [d, setD] = useState(null);
  const [email, setEmail] = useState("");
  const [cust, setCust] = useState(null);
  const [adj, setAdj] = useState({ coins: "", reason: "" });
  const [resetReason, setResetReason] = useState("");
  const [stepUp, setStepUp] = useState(null);
  const [busy, setBusy] = useState(false);
  const v = d || cfg;
  const num = (k) => (e) => setD({ ...v, [k]: e.target.value });
  const lookup = async () => { try { setCust((await sapi.get(`/studio/coins/customer?email=${encodeURIComponent(email)}`)).data); } catch (e) { toast.error(apiError(e)); setCust(null); } };
  const save = () => setStepUp({
    kind: "config",
    title: "Confirm coin rules change",
    description: "Updating earn/redemption rules affects all new orders.",
    confirmLabel: "Save rules",
  });
  const doAdj = () => setStepUp({
    kind: "adjust",
    title: "Confirm coin balance adjustment",
    description: `Apply ${adj.coins} coin adjustment for ${email}.`,
    confirmLabel: "Record adjustment",
  });
  const reset = () => setStepUp({
    kind: "mobile-reset",
    title: "Unlink verified mobile number",
    description: `Unlink the verified mobile number for ${email}? The customer will have to re-verify.`,
    confirmLabel: "Unlink mobile",
    destructive: true,
  });
  const runStepUp = async (mfaCode) => {
    if (!stepUp) return;
    setBusy(true);
    try {
      if (stepUp.kind === "config") {
        await sapi.put("/studio/coins/config", {
          enabled: !!v.enabled,
          earn_pct: +v.earn_pct,
          coin_value: +v.coin_value,
          max_redeem_pct: +v.max_redeem_pct,
          min_redeem: +v.min_redeem,
          expiry_days: +v.expiry_days,
          ...(Array.isArray(v.excluded_categories) ? { excluded_categories: v.excluded_categories } : {}),
          mfa_code: mfaCode,
        });
        setD(null);
        qc.invalidateQueries({ queryKey: ["studio", "coins-cfg"] });
        toast.success("Coins rules saved — applies to new orders only");
      } else if (stepUp.kind === "adjust") {
        await sapi.post("/studio/coins/adjust", { email, coins: +adj.coins, reason: adj.reason, mfa_code: mfaCode });
        toast.success("Adjustment recorded");
        setAdj({ coins: "", reason: "" });
        lookup();
        recheck();
      } else if (stepUp.kind === "mobile-reset") {
        await sapi.post("/studio/customers/mobile-reset", { email, reason: resetReason, mfa_code: mfaCode });
        toast.success("Mobile unlinked — the customer can verify a new number");
        setResetReason("");
        lookup();
      }
      setStepUp(null);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader overline="Customers" title="AaharNest Coins" desc="Rule changes apply to new orders; existing ledger entries keep the rules they were created with." />
      <div className="space-y-4">
        {v && (
          <Panel className="p-4" testid="coins-config">
            <p className="font-semibold">Programme rules</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={!!v.enabled} onChange={(e) => setD({ ...v, enabled: e.target.checked })} data-testid="coins-enabled" />Programme enabled</label>
              <Field label="Earn % of eligible spend"><Input value={v.earn_pct} onChange={num("earn_pct")} data-testid="coins-earn-pct" /></Field>
              <Field label="Coin value (₹)"><Input value={v.coin_value} onChange={num("coin_value")} data-testid="coins-value" /></Field>
              <Field label="Max redeem % of products"><Input value={v.max_redeem_pct} onChange={num("max_redeem_pct")} data-testid="coins-cap" /></Field>
              <Field label="Minimum coins to redeem"><Input value={v.min_redeem} onChange={num("min_redeem")} data-testid="coins-min" /></Field>
              <Field label="Expiry days (0 = never)"><Input value={v.expiry_days} onChange={num("expiry_days")} data-testid="coins-expiry" /></Field>
            </div>
            <Button className={`${btnPrimary} mt-3`} disabled={!d} onClick={save} data-testid="coins-save">Save rules</Button>
          </Panel>
        )}
        <Panel className="p-4" testid="coins-customer">
          <p className="font-semibold">Customer ledger</p>
          <div className="mt-2 flex gap-2"><Input placeholder="customer@email.com" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="coins-customer-email" /><Button variant="outline" onClick={lookup} data-testid="coins-customer-lookup">Look up</Button></div>
          {cust && (
            <div className="mt-3 space-y-3 text-[13px]">
              <p data-testid="coins-customer-summary"><b>{cust.customer.display_name || cust.customer.email}</b> · balance {cust.balance} · pending {cust.pending} · ledger {cust.ledger_sum}{cust.ledger_sum !== cust.balance ? " ⚠ mismatch" : ""} · mobile {cust.customer.mobile_verified ? `verified ••${(cust.customer.mobile || "").slice(-4)}` : "not verified"}</p>
              <div className="flex flex-wrap gap-2"><Input className="w-28" placeholder="± coins" value={adj.coins} onChange={(e) => setAdj({ ...adj, coins: e.target.value })} data-testid="coins-adj-amount" /><Input className="flex-1" placeholder="Reason (required)" value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} data-testid="coins-adj-reason" /><Button variant="outline" disabled={!adj.coins || adj.reason.length < 5} onClick={doAdj} data-testid="coins-adj-save">Record adjustment</Button></div>
              {cust.customer.mobile_verified && <div className="flex flex-wrap gap-2"><Input className="flex-1" placeholder="Why does the number need correcting? (required)" value={resetReason} onChange={(e) => setResetReason(e.target.value)} data-testid="mobile-reset-reason" /><Button variant="outline" className="text-red-700" disabled={resetReason.length < 10} onClick={reset} data-testid="mobile-reset">Unlink verified mobile</Button></div>}
              <ul className="max-h-64 overflow-y-auto">{cust.transactions.map((t) => <li key={t.id}>{new Date(t.at).toLocaleString()} · {t.type} · {t.coins} · {t.status}{t.order_number ? ` · ${t.order_number}` : ""}{t.reason ? ` · ${t.reason}` : ""}</li>)}</ul>
            </div>
          )}
        </Panel>
        <Panel className="p-4" testid="coins-reconcile">
          <p className="font-semibold">Reconciliation</p>
          <p className="text-[13px]">{rec ? `${rec.wallets} wallet(s) · ${rec.mismatches.length} mismatch(es) · ${rec.failures.length} failed reward event(s)` : "…"}</p>
          {(rec?.mismatches || []).map((m) => <p key={m.user_id} className="text-[12px] text-red-700">{m.user_id}: wallet {m.wallet} vs ledger {m.ledger}</p>)}
          {(rec?.failures || []).map((f, i) => <p key={i} className="text-[12px] text-red-700">{f.order_number} → {f.status}: {f.error}</p>)}
        </Panel>
      </div>
      <ConfirmDialog
        open={!!stepUp}
        onOpenChange={(o) => !o && setStepUp(null)}
        title={stepUp?.title || "Confirm action"}
        description={stepUp?.description}
        confirmLabel={stepUp?.confirmLabel || "Confirm"}
        destructive={!!stepUp?.destructive}
        stepUp
        busy={busy}
        onConfirm={runStepUp}
        testid="coins-stepup-dialog"
      />
    </>
  );
}
