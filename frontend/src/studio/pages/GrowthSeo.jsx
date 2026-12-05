/**
 * Google Growth & SEO Studio. Currently disabled on Node runtime pending backend migration.
 */
import { PageHeader, Panel, EmptyState } from "@/studio/ui";

export default function GrowthSeo() {
  return (
    <>
      <PageHeader
        overline="Growth"
        title="Search & AI Growth Studio"
        desc="SEO integrations (Search Console, GA4, Merchant Center, Tag Manager) are pending backend migration."
        testid="growth-seo-header"
      />
      <Panel className="p-8" testid="seo-disabled-panel">
        <EmptyState
          title="Growth & SEO integrations are coming soon"
          hint="Storefront canonical links, sitemap.xml, and robots.txt remain active. Live Google Search Console, GA4, and GEO API panels are disabled in Admin Studio until configured and migrated."
        />
      </Panel>
    </>
  );
}
