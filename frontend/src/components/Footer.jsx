import { Logo } from "@/components/Logo";
import { LangLink } from "@/components/LangLink";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { MadeInIndiaBadge, PureGenuineBadge } from "@/components/Marks";
import { CertificationStrip } from "@/components/CertMarks";
import { useI18n } from "@/lib/i18n";

export function Footer() {
  const { t } = useI18n();
  const col = (title, links) => (
    <div>
      <p className="text-[11px] font-700 uppercase tracking-[0.22em] text-amber/90">{title}</p>
      <ul className="mt-3 space-y-0.5">
        {links.map(([label, to]) => (
          <li key={to}>
            <LangLink to={to} data-testid={`footer-${to}`}
              className="group inline-flex min-h-[36px] items-center gap-1.5 py-1 text-sm text-cream/70 transition-colors duration-200 hover:text-cream">
              <span className="h-px w-0 bg-amber transition-all duration-300 group-hover:w-3" />{label}
            </LangLink>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <footer className="relative mt-20 overflow-hidden bg-forest text-cream" data-testid="site-footer">
      {/* soft light + oversized wordmark watermark */}
      <div aria-hidden className="pointer-events-none absolute -top-40 left-1/2 h-80 w-[60rem] -translate-x-1/2 rounded-full bg-[#2f7d57]/40 blur-3xl" />
      <div aria-hidden className="grain pointer-events-none absolute inset-0 opacity-30" />
      <p aria-hidden className="pointer-events-none absolute -bottom-6 right-0 select-none font-serif text-[18vw] leading-none text-cream/[0.035] lg:text-[11rem]">AaharNest</p>

      <div className="relative mx-auto max-w-shell px-4 sm:px-6 lg:px-10 2xl:px-14">
        <div className="grid gap-10 py-14 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-12 lg:gap-8">
          <div className="sm:col-span-2 md:col-span-3 lg:col-span-4">
            <Logo onDark />
            <p className="mt-5 max-w-sm font-serif text-xl leading-snug text-cream">{t("footer.tagline")}</p>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-cream/60">{t("footer.blurb")}</p>
            <div className="mt-5 flex flex-wrap items-center gap-2"><MadeInIndiaBadge /><PureGenuineBadge onDark /></div>
          </div>
          <div className="lg:col-span-2">{col(t("footer.explore"), [
            [t("nav.shop"), "/shop"], [t("nav.categories"), "/categories"],
            [t("nav.deals"), "/daily-deals"], [t("nav.favourites"), "/top-picks"],
            [t("nav.fresh"), "/fresh-arrivals"], [t("nav.combos"), "/combo-packs"],
          ])}</div>
          <div className="lg:col-span-2">{col(t("footer.aboutHead"), [
            [t("nav.why"), "/why-aaharnest"], [t("nav.farmers"), "/farmers"], [t("common.madeInIndia"), "/made-in-india"],
            [t("nav.about"), "/about"], [t("common.explore"), "/community"],
          ])}</div>
          <div className="lg:col-span-2">{col(t("footer.help"), [
            [t("nav.support"), "/support"], [t("footer.faq"), "/faq"],
            [t("footer.shippingPolicy"), "/shipping"], [t("footer.returns"), "/refund-policy"],
            [t("footer.cancellation"), "/cancellation"],
          ])}</div>
          <div className="lg:col-span-2">{col(t("footer.legal"), [
            [t("footer.privacy"), "/privacy"], [t("footer.terms"), "/terms"],
            [t("footer.disclaimer"), "/disclaimer"], [t("footer.grievance"), "/grievance"],
          ])}</div>
        </div>

        <div className="rounded-3xl border border-cream/10 bg-black/10 p-4 backdrop-blur-sm sm:p-5" data-testid="footer-trust-panel">
          <div className="mb-3 flex items-center gap-3">
            <p className="text-[11px] font-700 uppercase tracking-[0.22em] text-amber/90">Certified &amp; licensed</p>
            <span className="h-px flex-1 bg-gradient-to-r from-cream/20 to-transparent" />
          </div>
          <CertificationStrip />
        </div>

        <div className="mt-8 flex flex-col items-center justify-between gap-4 border-t border-cream/10 py-6 md:flex-row">
          <p className="text-[13px] text-cream/55">© 2026 AaharNest. {t("footer.rights")}</p>
          <LanguageSwitcher />
        </div>
      </div>
    </footer>
  );
}
