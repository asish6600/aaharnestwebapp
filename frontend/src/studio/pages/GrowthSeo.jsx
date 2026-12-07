import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Search, AlertCircle, Sparkles, Calendar } from "lucide-react";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid } from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { sapi, apiError } from "@/studio/api";
import { PageHeader, Panel, Toolbar, Stat, FilterPills, DataTable, Pager, Pill, EmptyState, when } from "@/studio/ui";

const PAGE = 15;

export default function GrowthSeo() {
  const [days, setDays] = useState(30);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [bucket, setBucket] = useState("popular");
  const [page, setPage] = useState(1);

  const { data, isLoading, error } = useQuery({
    queryKey: ["studio", "search-insights", days, startDate, endDate, page],
    placeholderData: keepPreviousData,
    queryFn: () =>
      sapi
        .get("/studio/search-insights", {
          params: {
            days,
            start_date: startDate || undefined,
            end_date: endDate || undefined,
            page,
            page_size: PAGE,
          },
        })
        .then((r) => r.data),
  });

  const summary = data?.summary || { total_searches: 0, unique_terms: 0, zero_result_searches: 0, alias_searches: 0 };
  const rows = data?.[bucket] || [];
  const totalRows = data?.totals?.[bucket] || 0;
  const trends = data?.trends || [];

  return (
    <>
      <PageHeader
        overline="Growth & Analytics"
        title="Search Insights & Growth Studio"
        desc="First-party storefront search analytics (popular queries, zero-result gaps, regional alias matches, and trends). External Google APIs remain deferred until credentials are configured."
        testid="growth-seo-header"
      />

      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat testid="si-total" label="Total searches" value={summary.total_searches} icon={Search} />
        <Stat testid="si-unique" label="Unique terms" value={summary.unique_terms} icon={Calendar} />
        <Stat testid="si-zero" label="Zero-result searches" value={summary.zero_result_searches} icon={AlertCircle} tone={summary.zero_result_searches ? "warn" : "default"} />
        <Stat testid="si-alias" label="Alias / Odia matches" value={summary.alias_searches} icon={Sparkles} />
      </div>

      {trends.length > 0 && (
        <Panel className="mb-5 p-5" testid="search-trends-chart">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="st-serif text-[17px] font-semibold">Daily search volume (IST)</h3>
            <span className="text-[12px] text-[#526359]">Total searches vs zero-result queries</span>
          </div>
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trends} margin={{ left: 0, right: 8, top: 8 }}>
                <defs>
                  <linearGradient id="siTot" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#1B4D3E" stopOpacity={0.26} />
                    <stop offset="100%" stopColor="#1B4D3E" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#EEF2EF" vertical={false} />
                <XAxis dataKey="day" tickFormatter={(v) => v.slice(5)} tick={{ fontSize: 11, fill: "#526359" }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#526359" }} axisLine={false} tickLine={false} width={40} />
                <Tooltip />
                <Area type="monotone" dataKey="total" name="Total" stroke="#1B4D3E" strokeWidth={2} fill="url(#siTot)" />
                <Area type="monotone" dataKey="zero_result" name="Zero result" stroke="#D97706" strokeWidth={1.5} fill="none" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Panel>
      )}

      <Panel>
        <Toolbar>
          <FilterPills
            value={bucket}
            onChange={(v) => { setBucket(v); setPage(1); }}
            counts={data?.totals}
            options={[["popular", "Popular queries"], ["zero_result", "Zero-result queries"], ["alias_driven", "Alias matches"]]}
            testid="si-bucket-filter"
          />
          <div className="flex flex-wrap items-center gap-2">
            {[7, 30, 90].map((d) => (
              <Button key={d} size="sm" variant={days === d && !startDate && !endDate ? "default" : "outline"}
                className={days === d && !startDate && !endDate ? "bg-[#1B4D3E] text-white" : ""}
                onClick={() => { setDays(d); setStartDate(""); setEndDate(""); setPage(1); }} data-testid={`si-days-${d}`}>
                {d}d
              </Button>
            ))}
            <Input type="date" value={startDate} onChange={(e) => { setStartDate(e.target.value); setPage(1); }} className="h-8 w-36 text-[12px]" aria-label="Start date" data-testid="si-start-date" />
            <Input type="date" value={endDate} onChange={(e) => { setEndDate(e.target.value); setPage(1); }} className="h-8 w-36 text-[12px]" aria-label="End date" data-testid="si-end-date" />
          </div>
        </Toolbar>
        <DataTable
          rowKey="term"
          loading={isLoading}
          error={error && apiError(error)}
          rows={rows}
          empty="No searches recorded for this window"
          emptyHint="Storefront searches are logged automatically as shoppers browse the catalogue."
          testid="search-insights-table"
          columns={[
            { key: "term", label: "Search term", render: (r) => <span className="font-semibold">{r.term}</span> },
            { key: "count", label: "Searches", render: (r) => <Pill tone="info">{r.count}</Pill> },
            { key: "results", label: "Last results", render: (r) => r.results === 0 ? <Pill tone="warning">0 hits</Pill> : `${r.results} products` },
            { key: "last_at", label: "Last searched", render: (r) => when(r.last_at) },
          ]}
        />
        <Pager page={page} pageSize={PAGE} total={totalRows} onPage={setPage} />
      </Panel>
    </>
  );
}
