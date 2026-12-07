const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { createApp } = require("../app");
const { loadConfig } = require("../config/env");
const { hashPassword } = require("../security/password");
const { computeTotp } = require("../security/studio-auth");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createMockState } = require("./helpers/mock-db");

async function startServer({ dbState, envOverrides = {} } = {}) {
  const config = loadConfig({
    APP_ENV: "test",
    TRUSTED_PROXY_HOPS: "0",
    STUDIO_SECRET_KEY: "test_studio_secret_key_for_aes_gcm_32bytes",
    ...envOverrides,
  });
  const app = createApp({
    config,
    getDbState: () => dbState,
    rateLimiter: createRateLimiterStore(),
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

class Client {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
    this.studioCsrf = "";
  }

  async req(method, urlPath, { body, headers = {} } = {}) {
    const cookieStr = Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
    const isRaw = Buffer.isBuffer(body) || typeof body === "string";
    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(body !== undefined && !isRaw ? { "Content-Type": "application/json" } : {}),
        ...(cookieStr ? { Cookie: cookieStr } : {}),
        ...(this.cookies.has("an_csrf") && !["GET", "HEAD", "OPTIONS"].includes(method) && !("X-CSRF-Token" in headers)
          ? { "X-CSRF-Token": this.cookies.get("an_csrf") }
          : {}),
        ...(this.studioCsrf && !["GET", "HEAD", "OPTIONS"].includes(method) ? { "X-Studio-CSRF": this.studioCsrf } : {}),
        ...headers,
      },
      body: body !== undefined ? (isRaw ? body : JSON.stringify(body)) : undefined,
    });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of setCookies) {
      const pair = c.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("application/json")
      ? await res.json()
      : ct.startsWith("text/")
      ? await res.text()
      : Buffer.from(await res.arrayBuffer());
    if (data && typeof data === "object" && !Buffer.isBuffer(data) && data.csrf) {
      this.studioCsrf = data.csrf;
    }
    return { status: res.status, headers: res.headers, data };
  }
}

async function seedLoginStaff(client, db, { email, roles, password = "Strong!Password2026" }) {
  const id = crypto.randomUUID();
  await db.collection("staff").insertOne({
    id,
    email,
    name: roles.join(","),
    roles,
    status: "ACTIVE",
    password_hash: await hashPassword(password),
    must_change_password: false,
    mfa_enabled: false,
    mfa_secret_enc: null,
    recovery_codes: [],
    failed_logins: 0,
    created_at: new Date().toISOString(),
  });
  await client.req("GET", "/api/csrf");
  const l = await client.req("POST", "/api/studio/auth/login", { body: { email, password } });
  assert.equal(l.status, 200);
  const setup = await client.req("POST", "/api/studio/auth/mfa/setup", { body: {} });
  assert.equal(setup.status, 200);
  const conf = await client.req("POST", "/api/studio/auth/mfa/enable", {
    body: { code: computeTotp(setup.data.secret) },
  });
  assert.equal(conf.status, 200);
  return client;
}

function buildMultipart({ fields = {}, files = [] }) {
  const boundary = `----P2Boundary${crypto.randomBytes(6).toString("hex")}`;
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  for (const f of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.field || "file"}"; filename="${f.filename}"\r\nContent-Type: ${f.mime}\r\n\r\n`
      )
    );
    parts.push(f.buffer);
    parts.push(Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { boundary, body: Buffer.concat(parts) };
}

test("P2.1 Campaigns & Banners CRUD, IST scheduling, product linking, publish/archive/delete & RBAC", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "an-p2-1-"));
  const state = await createMockState();
  const srv = await startServer({ dbState: state, envOverrides: { STORAGE_LOCAL_ROOT: tmpDir } });

  try {
    const initialCount = await state.db.collection("campaigns").countDocuments({});
    assert.ok(initialCount >= 1);
    const sampleProd = await state.db.collection("products").findOne({ status: "PUBLISHED" });
    assert.ok(sampleProd);
    const prodSlug = sampleProd.slug;

    const contentMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "content@aaharnest.com",
      roles: ["content_manager"],
    });
    const orderMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "orders@aaharnest.com",
      roles: ["order_manager"],
    });

    // RBAC denial
    const denied = await orderMgr.req("GET", "/api/admin/campaigns");
    assert.equal(denied.status, 403);

    // Content manager can upload banner image
    const png1x1 = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
      "hex"
    );
    const mp = buildMultipart({ files: [{ filename: "diwali.png", mime: "image/png", buffer: png1x1 }] });
    const up = await contentMgr.req("POST", "/api/admin/upload-image", {
      body: mp.body,
      headers: { "Content-Type": `multipart/form-data; boundary=${mp.boundary}` },
    });
    assert.equal(up.status, 200);
    assert.match(up.data.url, /^\/api\/files\/uploads\//);

    // Existing seeded campaign preserved
    const list0 = await contentMgr.req("GET", "/api/admin/campaigns");
    assert.equal(list0.status, 200);
    assert.equal(list0.data.campaigns.length, initialCount);

    // Validation failures
    const badFest = await contentMgr.req("POST", "/api/admin/campaigns", {
      body: { campaign_name: "Bad", festival: "halloween" },
    });
    assert.equal(badFest.status, 400);
    const badDates = await contentMgr.req("POST", "/api/admin/campaigns", {
      body: { campaign_name: "Bad Dates", start_at: "2027-01-10T10:00", end_at: "2027-01-05T10:00" },
    });
    assert.equal(badDates.status, 400);

    // Create with IST naive dates + product link
    const created = await contentMgr.req("POST", "/api/admin/campaigns", {
      body: {
        campaign_name: "Diwali Harvest Special",
        festival: "diwali",
        discount_type: "percentage",
        discount_value: 20,
        banner_image: up.data.url,
        start_at: "2025-10-01T00:00",
        end_at: "2099-11-15T23:59",
        status: "inactive",
        product_slugs: [prodSlug],
        priority: 95,
      },
    });
    assert.equal(created.status, 200);
    const slug = created.data.campaign.campaign_slug;
    assert.equal(slug, "diwali-harvest-special");
    // 2025-10-01T00:00 IST == 2025-09-30T18:30:00.000Z
    assert.equal(created.data.campaign.start_at, "2025-09-30T18:30:00.000Z");
    assert.deepEqual(created.data.campaign.product_slugs, [prodSlug]);
    assert.equal(created.data.campaign.is_live, false);

    // Publish -> is_live true & visible on public /campaign/festival
    const pub = await contentMgr.req("POST", `/api/admin/campaigns/${slug}/publish`);
    assert.equal(pub.status, 200);
    assert.equal(pub.data.campaign.status, "active");
    assert.equal(pub.data.campaign.is_live, true);

    const fest = await new Client(srv.baseUrl).req("GET", "/api/campaign/festival");
    assert.equal(fest.status, 200);
    assert.equal(fest.data.campaign.campaign_slug, slug);
    assert.equal(fest.data.campaign.has_products, true);

    // Prevent deleting live campaign directly
    const delLive = await contentMgr.req("DELETE", `/api/admin/campaigns/${slug}`);
    assert.equal(delLive.status, 409);

    // Archive unlinks products safely
    const arch = await contentMgr.req("POST", `/api/admin/campaigns/${slug}/archive`);
    assert.equal(arch.status, 200);
    assert.equal(arch.data.campaign.status, "archived");
    assert.equal(arch.data.campaign.is_live, false);
    const prod = await state.db.collection("products").findOne({ slug: prodSlug });
    assert.equal(prod.campaign_slug, null);

    // Now safe to delete archived campaign, while seeded launch offer stays untouched
    const delOk = await contentMgr.req("DELETE", `/api/admin/campaigns/${slug}`);
    assert.equal(delOk.status, 200);
    const stillLaunch = await state.db.collection("campaigns").findOne({ campaign_slug: "aaharnest-launch-offer" });
    assert.ok(stillLaunch);

    const audits = await state.db.collection("audit_logs").find({ target_id: slug }).toArray();
    assert.deepEqual(
      audits.map((a) => a.action),
      ["campaign.created", "campaign.published", "campaign.archived", "campaign.deleted"]
    );
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P2.2 & P2.3 Recipes & Articles CMS: preserves seeded items + Odia fields, drafts, preview sections & SEO", async () => {
  const state = await createMockState();
  const srv = await startServer({ dbState: state });

  try {
    const seededRecCount = await state.db.collection("recipes").countDocuments({});
    const seededArtCount = await state.db.collection("articles").countDocuments({});
    assert.equal(seededRecCount, 34);
    assert.equal(seededArtCount, 15);

    const contentMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "editor@aaharnest.com",
      roles: ["content_manager"],
    });
    const supportMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "care@aaharnest.com",
      roles: ["customer_support"],
    });
    assert.equal((await supportMgr.req("GET", "/api/studio/content/recipes")).status, 403);

    // Seeded recipe with custom Odia payload preserved on edit
    await state.db.collection("recipes").updateOne(
      { slug: "chakuli-pitha" },
      { $set: { odia: { title: "ଚକୁଳି ପିଠା", notes: "ପାରମ୍ପରିକ ଓଡ଼ିଆ" } } }
    );
    const updRec = await contentMgr.req("PUT", "/api/studio/content/recipes/chakuli-pitha", {
      body: { title: "Chakuli Pitha", prep: "25 min", cook: "15 min", status: "PUBLISHED" },
    });
    assert.equal(updRec.status, 200);
    assert.equal(updRec.data.item.prep, "25 min");
    assert.deepEqual(updRec.data.item.odia, { title: "ଚକୁଳି ପିଠା", notes: "ପାରମ୍ପରିକ ଓଡ଼ିଆ" });

    // Create draft recipe -> hidden from public count until published
    const pubCountBefore = (await new Client(srv.baseUrl).req("GET", "/api/recipes-count")).data.count;
    const recRes = await contentMgr.req("POST", "/api/studio/content/recipes", {
      body: {
        title: "Millet Khichdi Bowl",
        category: "Lunch",
        summary: "Wholesome foxtail millet and moong dal.",
        prep: "10 min",
        cook: "20 min",
        minutes: 30,
        ingredients: ["1 cup foxtail millet", "½ cup moong dal"],
        steps: ["Wash millet and dal.", "Pressure cook 3 whistles."],
        status: "DRAFT",
      },
    });
    assert.equal(recRes.status, 200);
    assert.equal(recRes.data.item.slug, "millet-khichdi-bowl");
    assert.equal((await new Client(srv.baseUrl).req("GET", "/api/recipes-count")).data.count, pubCountBefore);

    const pubRec = await contentMgr.req("POST", "/api/studio/content/recipes/millet-khichdi-bowl/publish");
    assert.equal(pubRec.status, 200);
    assert.equal((await new Client(srv.baseUrl).req("GET", "/api/recipes-count")).data.count, pubCountBefore + 1);
    const unpubRec = await contentMgr.req("POST", "/api/studio/content/recipes/millet-khichdi-bowl/unpublish");
    assert.equal(unpubRec.status, 200);
    assert.equal(unpubRec.data.item.status, "DRAFT");

    // Articles: structured headings/paragraphs/lists + SEO fields + draft/publish
    const artRes = await contentMgr.req("POST", "/api/studio/content/articles", {
      body: {
        title: "Cold Pressed Oil Guide",
        category: "Nutrition",
        summary: "Why unrefined mustard and sesame oils matter.",
        body: "## Extraction Method\nWood-pressed below 45C.\n\n- Zero hexane\n- Natural antioxidants",
        seo_title: "Cold Pressed Oil Benefits | AaharNest",
        seo_description: "Learn how wood-pressed mustard oil retains natural aroma.",
        status: "DRAFT",
      },
    });
    assert.equal(artRes.status, 200);
    assert.deepEqual(artRes.data.item.sections, [
      { type: "h", text: "Extraction Method" },
      { type: "p", text: "Wood-pressed below 45C." },
      { type: "ul", items: ["Zero hexane", "Natural antioxidants"] },
    ]);
    assert.equal((await new Client(srv.baseUrl).req("GET", "/api/articles/cold-pressed-oil-guide")).status, 404);

    await contentMgr.req("POST", "/api/studio/content/articles/cold-pressed-oil-guide/publish");
    const pubArt = await new Client(srv.baseUrl).req("GET", "/api/articles/cold-pressed-oil-guide");
    assert.equal(pubArt.status, 200);
    assert.equal(pubArt.data.article.seo_title, "Cold Pressed Oil Benefits | AaharNest");
    assert.equal(pubArt.data.article.sections.length, 3);
  } finally {
    await srv.close();
  }
});

test("P2.4 FAQs (create, reorder, draft/publish, delete) & Legal CMS (draft, version history, publish/unpublish, RBAC)", async () => {
  const state = await createMockState();
  const srv = await startServer({ dbState: state });

  try {
    const contentMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "cms@aaharnest.com",
      roles: ["content_manager"],
    });
    const complianceMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "compliance@aaharnest.com",
      roles: ["compliance_manager"],
    });

    // RBAC cross-boundary check
    assert.equal((await contentMgr.req("GET", "/api/studio/legal")).status, 403);
    assert.equal((await complianceMgr.req("GET", "/api/studio/faqs")).status, 403);

    // FAQs: create 2, reorder, publish 1, verify public /api/content/faqs, soft delete
    const f1 = await contentMgr.req("POST", "/api/studio/faqs", {
      body: { question: "Do you deliver to rural Odisha?", answer: "Yes, via pin-code couriers.", group: "Shipping", status: "PUBLISHED" },
    });
    const f2 = await contentMgr.req("POST", "/api/studio/faqs", {
      body: { question: "Are your millets unpolished?", answer: "Yes, minimally processed only.", group: "Shipping", status: "PUBLISHED" },
    });
    const f3 = await contentMgr.req("POST", "/api/studio/faqs", {
      body: { question: "Draft hidden FAQ?", answer: "Draft only answer.", group: "Shipping", status: "DRAFT" },
    });
    assert.equal(f1.status, 200);
    assert.equal(f2.status, 200);
    assert.equal(f3.status, 200);

    const reord = await contentMgr.req("PUT", "/api/studio/faqs/reorder", {
      body: { ids: [f2.data.item.id, f1.data.item.id, f3.data.item.id] },
    });
    assert.equal(reord.status, 200);
    assert.equal(reord.data.items[0].id, f2.data.item.id);
    assert.equal(reord.data.items[0].order, 1);

    const pubFaqs = await new Client(srv.baseUrl).req("GET", "/api/content/faqs");
    assert.equal(pubFaqs.status, 200);
    assert.equal(pubFaqs.data.items.length, 2);
    assert.equal(pubFaqs.data.items[0].id, f2.data.item.id);

    const delFaq = await contentMgr.req("DELETE", `/api/studio/faqs/${f1.data.item.id}`);
    assert.equal(delFaq.status, 200);
    assert.equal((await new Client(srv.baseUrl).req("GET", "/api/content/faqs")).data.items.length, 1);

    // Legal: cannot publish without draft -> 400
    assert.equal((await complianceMgr.req("POST", "/api/studio/legal/privacy/publish")).status, 400);

    // Save draft -> storefront still 404 (no published override)
    const draft1 = await complianceMgr.req("PUT", "/api/studio/legal/privacy/draft", {
      body: {
        title: "Privacy Policy v1",
        intro: "Updated customer data protection summary.",
        sections: [{ heading: "Data collected", body: "Order email and delivery address." }],
      },
    });
    assert.equal(draft1.status, 200);
    assert.equal((await new Client(srv.baseUrl).req("GET", "/api/content/legal/privacy")).status, 404);

    // Publish -> storefront returns override & versions has 1
    const pub1 = await complianceMgr.req("POST", "/api/studio/legal/privacy/publish");
    assert.equal(pub1.status, 200);
    assert.equal(pub1.data.published.version, 1);
    const livePriv = await new Client(srv.baseUrl).req("GET", "/api/content/legal/privacy");
    assert.equal(livePriv.status, 200);
    assert.equal(livePriv.data.title, "Privacy Policy v1");

    // Second draft & publish -> versions has 2
    await complianceMgr.req("PUT", "/api/studio/legal/privacy/draft", {
      body: { title: "Privacy Policy v2", intro: "Second revision.", sections: [{ heading: "Retention", body: "30 days." }] },
    });
    const pub2 = await complianceMgr.req("POST", "/api/studio/legal/privacy/publish");
    assert.equal(pub2.data.published.version, 2);
    const pageDetail = await complianceMgr.req("GET", "/api/studio/legal/privacy");
    assert.equal(pageDetail.data.page.versions.length, 2);

    // Unpublish -> storefront returns 404 fallback again, version history preserved
    const unpub = await complianceMgr.req("POST", "/api/studio/legal/privacy/unpublish");
    assert.equal(unpub.status, 200);
    assert.equal((await new Client(srv.baseUrl).req("GET", "/api/content/legal/privacy")).status, 404);
    assert.equal((await complianceMgr.req("GET", "/api/studio/legal/privacy")).data.page.versions.length, 2);
  } finally {
    await srv.close();
  }
});

test("P2.5 & P2.6 Compliance Document Vault (PDF/image, magic-byte validation, private access block) & Trust Marks", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "an-p2-vault-"));
  const state = await createMockState();
  const srv = await startServer({ dbState: state, envOverrides: { STORAGE_LOCAL_ROOT: tmpDir } });

  try {
    const complianceMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "vault@aaharnest.com",
      roles: ["compliance_manager"],
    });
    const contentMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "cms2@aaharnest.com",
      roles: ["content_manager"],
    });

    // RBAC denial
    assert.equal((await contentMgr.req("GET", "/api/studio/documents")).status, 403);
    assert.equal((await contentMgr.req("GET", "/api/studio/trust-marks")).status, 403);

    // Reject spoofed PDF (PNG bytes or EXE bytes claiming application/pdf)
    const spoofMp = buildMultipart({
      fields: { title: "Spoofed Cert", doc_type: "ORGANIC_CERTIFICATE" },
      files: [{ filename: "evil.pdf", mime: "application/pdf", buffer: Buffer.from("MZ-NOT-A-PDF") }],
    });
    const spoofRes = await complianceMgr.req("POST", "/api/studio/documents", {
      body: spoofMp.body,
      headers: { "Content-Type": `multipart/form-data; boundary=${spoofMp.boundary}` },
    });
    assert.equal(spoofRes.status, 400);

    // Upload genuine PDF compliance certificate
    const pdfBuf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
    const docMp = buildMultipart({
      fields: {
        title: "NPOP Organic Scope Cert",
        doc_type: "ORGANIC_CERTIFICATE",
        supplier: "Koraput Farmers Co-op",
        number: "NPOP/ORG/2026/001",
        valid_until: "2099-12-31",
        product_slugs: "ragi-flour-1kg",
      },
      files: [{ filename: "npop-cert.pdf", mime: "application/pdf", buffer: pdfBuf }],
    });
    const upDoc = await complianceMgr.req("POST", "/api/studio/documents", {
      body: docMp.body,
      headers: { "Content-Type": `multipart/form-data; boundary=${docMp.boundary}` },
    });
    assert.equal(upDoc.status, 200);
    assert.equal(upDoc.data.document.validity, "VALID");
    assert.equal(upDoc.data.document.storage_path, undefined);

    // Verify private file CANNOT be read via public /api/files/* even knowing stored filename
    const storedRec = await state.db.collection("compliance_documents").findOne({ id: upDoc.data.document.id });
    assert.match(storedRec.storage_path, /^private\/compliance\//);
    const publicLeak = await new Client(srv.baseUrl).req("GET", `/api/files/${storedRec.storage_path}`);
    assert.equal(publicLeak.status, 404);

    // Authorized download succeeds with matching bytes and no-store
    const dlDenied = await contentMgr.req("GET", `/api/studio/documents/${upDoc.data.document.id}/file`);
    assert.equal(dlDenied.status, 403);
    const dlOk = await complianceMgr.req("GET", `/api/studio/documents/${upDoc.data.document.id}/file`);
    assert.equal(dlOk.status, 200);
    assert.equal(Buffer.from(dlOk.data).equals(pdfBuf), true);

    // Archive hides document from active vault
    const arch = await complianceMgr.req("DELETE", `/api/studio/documents/${upDoc.data.document.id}`);
    assert.equal(arch.status, 200);
    assert.equal((await complianceMgr.req("GET", "/api/studio/documents")).data.items.length, 0);

    // Trust Marks: 3 marks initialized; demo/empty & expired marks never show as valid
    const tm0 = await complianceMgr.req("GET", "/api/studio/trust-marks");
    assert.equal(tm0.status, 200);
    assert.ok(tm0.data.marks.fssai && tm0.data.marks.iso22000 && tm0.data.marks.iso9001);
    assert.equal(tm0.data.marks.fssai.placeholder, true);

    // Invalid FSSAI number -> 400
    assert.equal(
      (await complianceMgr.req("PUT", "/api/studio/trust-marks/fssai", { body: { number: "12345" } })).status,
      400
    );

    // Valid FSSAI number + future expiry shows on storefront without placeholder flag
    const saveFssai = await complianceMgr.req("PUT", "/api/studio/trust-marks/fssai", {
      body: { number: "10026123456789", valid_until: "2099-12-31", enabled: true },
    });
    assert.equal(saveFssai.status, 200);
    assert.equal(saveFssai.data.mark.placeholder, false);

    // Expired ISO22000 must stay hidden from storefront
    await complianceMgr.req("PUT", "/api/studio/trust-marks/iso22000", {
      body: { number: "ISO-OLD-999", valid_until: "2020-01-01", enabled: true },
    });

    // Upload trust mark logo <= 2MB & delete it
    const png1x1 = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
      "hex"
    );
    const logoMp = buildMultipart({ files: [{ filename: "fssai.png", mime: "image/png", buffer: png1x1 }] });
    const upLogo = await complianceMgr.req("POST", "/api/studio/trust-marks/fssai/logo", {
      body: logoMp.body,
      headers: { "Content-Type": `multipart/form-data; boundary=${logoMp.boundary}` },
    });
    assert.equal(upLogo.status, 200);
    assert.match(upLogo.data.mark.logo_url, /^\/api\/files\/uploads\/trust-fssai-/);

    // Public storefront endpoint: fssai visible & non-placeholder, iso22000 expired -> hidden
    const pubMarks = await new Client(srv.baseUrl).req("GET", "/api/content/trust-marks");
    assert.equal(pubMarks.status, 200);
    const fssaiPub = pubMarks.data.marks.find((m) => m.key === "fssai");
    assert.ok(fssaiPub);
    assert.equal(fssaiPub.placeholder, false);
    assert.equal(fssaiPub.number, "10026123456789");
    assert.equal(pubMarks.data.marks.some((m) => m.key === "iso22000"), false);

    // Remove logo
    const rmLogo = await complianceMgr.req("DELETE", "/api/studio/trust-marks/fssai/logo");
    assert.equal(rmLogo.status, 200);
    assert.equal(rmLogo.data.mark.logo_url, "");
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P2.7 Customer support escalation preserves transcript, links ticket, assigns staff & audits", async () => {
  const state = await createMockState();
  const srv = await startServer({ dbState: state });

  try {
    const supportAgent = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "agent@aaharnest.com",
      roles: ["customer_support"],
    });
    const orderMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "orderonly@aaharnest.com",
      roles: ["order_manager"],
    });

    const agentDoc = await state.db.collection("staff").findOne({ email: "agent@aaharnest.com" });

    // Customer starts a chat session & sends a message
    const customer = new Client(srv.baseUrl);
    await customer.req("GET", "/api/csrf");
    const started = await customer.req("POST", "/api/support/chat/start", {
      body: { name: "Sita Patel", email: "sita@example.com", phone: "9876543210", lang: "en" },
    });
    assert.equal(started.status, 200);
    const chatId = started.data.chat_id;
    await customer.req("POST", `/api/support/chat/${chatId}/message`, {
      body: { text: "My bottle arrived leaking slightly, please help." },
    });

    // RBAC denial for non-chatbot staff
    assert.equal((await orderMgr.req("GET", "/api/studio/chats")).status, 403);

    // Chat detail returns escalation_enabled=true & messages
    const detail0 = await supportAgent.req("GET", `/api/studio/chats/${chatId}`);
    assert.equal(detail0.status, 200);
    assert.equal(detail0.data.escalation_enabled, true);
    assert.ok(detail0.data.messages.length >= 2);

    // Escalate chat -> creates linked ticket with full transcript & staff assignment
    const esc = await supportAgent.req("POST", `/api/studio/chats/${chatId}/escalate`, {
      body: {
        summary: "Customer received leaking bottle; needs replacement review.",
        intent: "DAMAGED",
        assigned_to: agentDoc.id,
      },
    });
    assert.equal(esc.status, 200);
    assert.match(esc.data.ticket_number, /^TKT-/);
    assert.equal(esc.data.ticket.chat_id, chatId);
    assert.equal(esc.data.ticket.escalated, true);
    assert.equal(esc.data.ticket.escalation_status, "ESCALATED");
    assert.equal(esc.data.ticket.assigned_to_email, "agent@aaharnest.com");
    assert.ok(esc.data.ticket.transcript.length >= 2);
    assert.equal(esc.data.chat.escalated, true);

    // Update escalation status via PATCH
    const updEsc = await supportAgent.req("PATCH", `/api/studio/chats/${chatId}/escalation`, {
      body: { escalation_status: "IN_REVIEW" },
    });
    assert.equal(updEsc.status, 200);
    assert.equal(updEsc.data.chat.escalation_status, "IN_REVIEW");

    // Verify audit events recorded
    const aud = await state.db
      .collection("audit_logs")
      .find({ action: { $in: ["chat.escalated", "chat.escalation_updated"] } })
      .toArray();
    assert.equal(aud.length, 2);
  } finally {
    await srv.close();
  }
});

test("P2.8 Search Insights analytics: logs alias & zero-result searches, aggregates trends & pagination with RBAC", async () => {
  const state = await createMockState();
  const srv = await startServer({ dbState: state });

  try {
    const prodMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "pm@aaharnest.com",
      roles: ["product_manager"],
    });
    const orderMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "om@aaharnest.com",
      roles: ["order_manager"],
    });

    assert.equal((await orderMgr.req("GET", "/api/studio/search-insights")).status, 403);

    // Ensure a product carries an alias ("mandia") and run live storefront searches
    await state.db.collection("products").updateOne(
      { slug: "organic-ragi-whole-grain" },
      { $set: { aliases: ["Mandia", "Nachni"] } }
    );
    const anon = new Client(srv.baseUrl);
    await anon.req("GET", "/api/search?q=mandia");
    await anon.req("GET", "/api/search?q=mandia");
    await anon.req("GET", "/api/search?q=xyznonexistentproduct");
    await new Promise((r) => setTimeout(r, 40)); // allow async best-effort logSearch insert

    // Seed older search outside 7d window to verify date filtering
    await state.db.collection("search_logs").insertOne({
      q: "old winter query",
      norm: "old winter query",
      results: 0,
      zero: true,
      alias_hit: false,
      at: "2020-01-01T10:00:00.000Z",
    });

    const si7 = await prodMgr.req("GET", "/api/studio/search-insights?days=7&page=1&page_size=5");
    assert.equal(si7.status, 200);
    assert.equal(si7.data.summary.total_searches, 3);
    assert.equal(si7.data.summary.zero_result_searches, 1);
    assert.equal(si7.data.summary.alias_searches, 2);
    assert.equal(si7.data.popular[0].term, "mandia");
    assert.equal(si7.data.popular[0].count, 2);
    assert.equal(si7.data.zero_result[0].term, "xyznonexistentproduct");
    assert.equal(si7.data.alias_driven[0].term, "mandia");
    assert.ok(si7.data.trends.length >= 1);

    // Date range filter explicitly matching 2020 entry
    const si2020 = await prodMgr.req(
      "GET",
      "/api/studio/search-insights?start_date=2020-01-01&end_date=2020-01-02"
    );
    assert.equal(si2020.status, 200);
    assert.equal(si2020.data.summary.total_searches, 1);
    assert.equal(si2020.data.zero_result[0].term, "old winter query");
  } finally {
    await srv.close();
  }
});

test("P2.1 Hardening: >20 legal versions monotonic, trust-mark enabled preserved, and escalation assignee RBAC", async () => {
  const state = await createMockState();
  const srv = await startServer({ dbState: state });

  try {
    const admin = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "super@aaharnest.com",
      roles: ["super_admin"],
    });
    const supportAgent = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "sup-ok@aaharnest.com",
      roles: ["customer_support"],
    });
    const orderMgr = await seedLoginStaff(new Client(srv.baseUrl), state.db, {
      email: "order-unauth@aaharnest.com",
      roles: ["order_manager"],
    });

    const inactiveSupportId = crypto.randomUUID();
    await state.db.collection("staff").insertOne({
      id: inactiveSupportId,
      email: "inactive-sup@aaharnest.com",
      name: "Inactive Support",
      roles: ["customer_support"],
      status: "DISABLED",
      password_hash: await hashPassword("Strong!Password2026"),
      must_change_password: false,
      mfa_enabled: false,
      created_at: new Date().toISOString(),
    });

    const adminDoc = await state.db.collection("staff").findOne({ email: "super@aaharnest.com" });
    const supportDoc = await state.db.collection("staff").findOne({ email: "sup-ok@aaharnest.com" });
    const orderMgrDoc = await state.db.collection("staff").findOne({ email: "order-unauth@aaharnest.com" });

    // 1. Legal policy version counter remains monotonically increasing past 20 retained snapshots
    const publishedVersions = [];
    for (let i = 1; i <= 23; i++) {
      const dr = await admin.req("PUT", "/api/studio/legal/terms/draft", {
        body: { title: `Terms Revision ${i}`, intro: `Intro ${i}`, sections: [{ heading: "Clause", body: `Body ${i}` }] },
      });
      assert.equal(dr.status, 200);
      const pb = await admin.req("POST", "/api/studio/legal/terms/publish");
      assert.equal(pb.status, 200);
      assert.equal(pb.data.published.version, i);
      assert.ok(pb.data.published.published_at);
      publishedVersions.push(pb.data.published.version);
    }
    assert.equal(new Set(publishedVersions).size, 23);
    assert.deepEqual(publishedVersions.slice(-3), [21, 22, 23]);

    const termsPage = await admin.req("GET", "/api/studio/legal/terms");
    assert.equal(termsPage.status, 200);
    assert.equal(termsPage.data.page.versions.length, 20);
    assert.equal(termsPage.data.page.versions[0].version, 4);
    assert.equal(termsPage.data.page.versions[19].version, 23);
    assert.equal(termsPage.data.page.published.version, 23);
    assert.equal(termsPage.data.page.published.title, "Terms Revision 23");

    // 2. Trust Mark enabled-state preservation when enabled is omitted
    const disableRes = await admin.req("PUT", "/api/studio/trust-marks/iso9001", {
      body: { number: "ISO-9001-AAA", valid_until: "2099-12-31", enabled: false },
    });
    assert.equal(disableRes.status, 200);
    assert.equal(disableRes.data.mark.enabled, false);

    // Omitting enabled must NOT flip false back to true
    const keepDisabled = await admin.req("PUT", "/api/studio/trust-marks/iso9001", {
      body: { number: "ISO-9001-BBB", valid_until: "2099-12-31" },
    });
    assert.equal(keepDisabled.status, 200);
    assert.equal(keepDisabled.data.mark.enabled, false);
    assert.equal(keepDisabled.data.mark.number, "ISO-9001-BBB");

    // Explicitly enabling works, and omitting enabled thereafter preserves true
    const enableRes = await admin.req("PUT", "/api/studio/trust-marks/iso9001", {
      body: { number: "ISO-9001-BBB", valid_until: "2099-12-31", enabled: true },
    });
    assert.equal(enableRes.status, 200);
    assert.equal(enableRes.data.mark.enabled, true);

    const keepEnabled = await admin.req("PUT", "/api/studio/trust-marks/iso9001", {
      body: { number: "ISO-9001-CCC", valid_until: "2099-12-31" },
    });
    assert.equal(keepEnabled.status, 200);
    assert.equal(keepEnabled.data.mark.enabled, true);

    // Non-boolean enabled rejected cleanly
    const badBool = await admin.req("PUT", "/api/studio/trust-marks/iso9001", {
      body: { number: "ISO-9001-CCC", enabled: "true" },
    });
    assert.equal(badBool.status, 400);

    // 3. Direct API escalation rejects unauthorized and inactive staff assignees, allows support & super_admin
    const cust = new Client(srv.baseUrl);
    await cust.req("GET", "/api/csrf");
    const chat = await cust.req("POST", "/api/support/chat/start", {
      body: { name: "Hardening Tester", email: "hardening@example.com", phone: "9876543211", lang: "en" },
    });
    const chatId = chat.data.chat_id;

    const unauthEsc = await supportAgent.req("POST", `/api/studio/chats/${chatId}/escalate`, {
      body: { summary: "Try assigning order_manager", intent: "OTHER", assigned_to: orderMgrDoc.id },
    });
    assert.equal(unauthEsc.status, 403);

    const inactiveEsc = await supportAgent.req("POST", `/api/studio/chats/${chatId}/escalate`, {
      body: { summary: "Try assigning disabled support", intent: "OTHER", assigned_to: inactiveSupportId },
    });
    assert.equal(inactiveEsc.status, 400);

    const okSupEsc = await supportAgent.req("POST", `/api/studio/chats/${chatId}/escalate`, {
      body: { summary: "Assign authorized customer_support", intent: "DAMAGED", assigned_to: supportDoc.id },
    });
    assert.equal(okSupEsc.status, 200);
    assert.equal(okSupEsc.data.ticket.assigned_to, supportDoc.id);
    assert.equal(okSupEsc.data.ticket.assigned_to_email, "sup-ok@aaharnest.com");

    // Reassignment via PATCH /escalation rejects unauthorized & inactive staff, succeeds for super_admin
    const unauthPatch = await supportAgent.req("PATCH", `/api/studio/chats/${chatId}/escalation`, {
      body: { assigned_to: orderMgrDoc.id },
    });
    assert.equal(unauthPatch.status, 403);

    const inactivePatch = await supportAgent.req("PATCH", `/api/studio/chats/${chatId}/escalation`, {
      body: { assigned_to: inactiveSupportId },
    });
    assert.equal(inactivePatch.status, 400);

    const okAdminPatch = await supportAgent.req("PATCH", `/api/studio/chats/${chatId}/escalation`, {
      body: { escalation_status: "IN_REVIEW", assigned_to: adminDoc.id },
    });
    assert.equal(okAdminPatch.status, 200);
    assert.equal(okAdminPatch.data.chat.assigned_to, adminDoc.id);
    assert.equal(okAdminPatch.data.chat.assigned_to_email, "super@aaharnest.com");
  } finally {
    await srv.close();
  }
});
