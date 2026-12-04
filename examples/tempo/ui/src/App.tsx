import { useEffect, useMemo, useRef, useState } from "react";
import {
  ResponsiveContainer, PieChart, Pie, Cell, Tooltip, BarChart, Bar, XAxis, YAxis, CartesianGrid,
} from "recharts";
import { Clock, Play, Square, Plus, LogOut, Users, Download } from "lucide-react";
import { api, download, setToken, hasToken, type Me, type Project, type Category, type Entry, type Report, type Timer } from "./api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";

const COLORS = ["#6366f1", "#22c55e", "#f97316", "#06b6d4", "#ec4899", "#eab308", "#a855f7", "#14b8a6", "#ef4444", "#3b82f6"];
const hrs = (m: number) => (m / 60).toFixed(1) + "h";
const today = () => new Date().toISOString().slice(0, 10);
type RangeKind = "week" | "month" | "year";
function rangeOf(kind: RangeKind): [string, string] {
  const now = new Date();
  if (kind === "week") { const d = new Date(now); d.setDate(d.getDate() - 6); return [d.toISOString().slice(0, 10), today()]; }
  if (kind === "year") return [`${now.getFullYear()}-01-01`, `${now.getFullYear()}-12-31`];
  return [`${now.toISOString().slice(0, 7)}-01`, today()];
}

export default function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    api<Me>("/me").then((r) => { if (r.ok) setMe(r.data); else setToken(null); setReady(true); });
  }, []);
  if (!ready) return null;
  return me ? <Dashboard me={me} onLogout={() => { setToken(null); setMe(null); }} /> : <Login onAuthed={setMe} />;
}

function Login({ onAuthed }: { onAuthed: (m: Me) => void }) {
  const [email, setEmail] = useState("ada@acme.io");
  const [password, setPassword] = useState("pw12345678");
  const [role, setRole] = useState("member");
  const [msg, setMsg] = useState("Pick a role to register a demo account. Admins create projects & categories.");
  async function login() {
    const r = await api<any>("/login", "POST", { email, password });
    if (!r.ok) return setMsg(r.data.error || "login failed");
    setToken(r.data.access_token);
    const me = await api<Me>("/me");
    if (me.ok) onAuthed(me.data);
  }
  async function register() {
    const r = await api<any>("/register", "POST", { email, password, role });
    if (!r.ok && r.status !== 409) return setMsg(r.data.error || "register failed");
    login();
  }
  return (
    <div className="min-h-[100dvh] grid place-items-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader><CardTitle className="flex items-center gap-2 text-sm"><Clock className="size-4" /> tempo — sign in</CardTitle></CardHeader>
        <CardContent className="grid gap-3">
          <Input placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input type="password" placeholder="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <Select value={role} onValueChange={setRole}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="member">member</SelectItem><SelectItem value="admin">admin</SelectItem></SelectContent>
          </Select>
          <div className="flex gap-2">
            <Button className="flex-1" onClick={login}>Log in</Button>
            <Button className="flex-1" variant="outline" onClick={register}>Register</Button>
          </div>
          <p className="text-xs text-muted-foreground">{msg}</p>
        </CardContent>
      </Card>
    </div>
  );
}

function Dashboard({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const isAdmin = me.roles.includes("admin");
  const [projects, setProjects] = useState<Project[]>([]);
  const [cats, setCats] = useState<Category[]>([]);
  const [range, setRange] = useState<RangeKind>("month");
  const [scopeAll, setScopeAll] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const canSeeAll = me.can_see_all || report?.can_see_all;

  const [from, to] = rangeOf(range);
  async function refreshMeta() {
    setProjects((await api<{ items: Project[] }>("/projects")).data.items || []);
    setCats((await api<{ items: Category[] }>("/categories")).data.items || []);
  }
  async function refresh() {
    const sc = scopeAll && canSeeAll ? "all" : "me";
    setReport((await api<Report>(`/report?from=${from}&to=${to}&scope=${sc}`)).data);
    setEntries((await api<{ entries: Entry[] }>(`/entries?from=${from}&to=${to}`)).data.entries || []);
  }
  useEffect(() => { refreshMeta(); }, []);
  useEffect(() => { refresh(); /* eslint-disable-next-line */ }, [range, scopeAll]);

  async function logout() { await api("/logout", "POST"); onLogout(); }

  return (
    <div className="min-h-[100dvh]">
      {window.self === window.top && (
        <header className="sticky top-0 z-10 flex items-center gap-2 border-b bg-card/80 px-4 py-3 backdrop-blur">
          <Clock className="size-5 text-primary" />
          <span className="font-semibold">tempo</span>
          <span className="text-muted-foreground text-sm hidden sm:inline">· worktime</span>
          <div className="flex-1" />
          <Badge className="max-w-[45vw] truncate">{me.email} · {me.roles.join(",")}</Badge>
          <a href="/" className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-accent">← Portal</a>
        </header>
      )}

      <main className="mx-auto max-w-5xl p-4">
        <Tabs defaultValue="log">
          <TabsList className="w-full sm:w-auto">
            <TabsTrigger value="log" className="flex-1 sm:flex-none">Log</TabsTrigger>
            <TabsTrigger value="calendar" className="flex-1 sm:flex-none">Calendar</TabsTrigger>
            <TabsTrigger value="reports" className="flex-1 sm:flex-none">Reports</TabsTrigger>
            {isAdmin && <TabsTrigger value="admin" className="flex-1 sm:flex-none">Admin</TabsTrigger>}
          </TabsList>

          <TabsContent value="log">
            <LogTab projects={projects} cats={cats} onChange={refresh} entries={entries} />
          </TabsContent>
          <TabsContent value="calendar">
            <CalendarWithWeek projects={projects} cats={cats} onChange={refresh} />
          </TabsContent>
          <TabsContent value="reports">
            <ReportsTab report={report} range={range} setRange={setRange}
              scopeAll={!!(scopeAll && canSeeAll)} setScopeAll={setScopeAll} canSeeAll={!!canSeeAll}
              onPdf={() => {
                const sc = scopeAll && canSeeAll ? "all" : "me";
                download(`/report.pdf?from=${from}&to=${to}&scope=${sc}`, `tempo-report-${from}_${to}.pdf`);
              }} />
          </TabsContent>
          {isAdmin && (
            <TabsContent value="admin"><AdminTab projects={projects} onChange={refreshMeta} /></TabsContent>
          )}
        </Tabs>
      </main>
    </div>
  );
}

function LogTab({ projects, cats, onChange, entries }:
  { projects: Project[]; cats: Category[]; onChange: () => void; entries: Entry[] }) {
  const [proj, setProj] = useState("");
  const [cat, setCat] = useState("");
  const [mins, setMins] = useState("30");
  const [timer, setTimer] = useState<Timer | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [editing, setEditing] = useState<Entry | null>(null);

  useEffect(() => { if (!proj && projects[0]) setProj(projects[0].id); }, [projects]);
  useEffect(() => { if (!cat && cats[0]) setCat(cats[0].id); }, [cats]);
  useEffect(() => { api<{ timer: Timer | null }>("/timer").then((r) => setTimer(r.data.timer)); }, []);
  useEffect(() => {
    if (!timer) return;
    const tick = () => setElapsed(Math.max(0, Math.floor(Date.now() / 1000) - timer.started));
    tick(); const h = setInterval(tick, 1000); return () => clearInterval(h);
  }, [timer]);

  async function log() {
    const m = Number(mins) || 0;
    if (!proj || !cat || m <= 0) return;
    await api("/entries", "POST", { project: proj, category: cat, minutes: m, day: today() });
    onChange();
  }
  async function toggleTimer() {
    if (timer) { await api("/timer/stop", "POST"); setTimer(null); onChange(); }
    else if (proj && cat) {
      const r = await api<Timer>("/timer/start", "POST", { project: proj, category: cat, day: today() });
      if (r.ok) setTimer(r.data);
    }
  }
  const clock =`${String(Math.floor(elapsed / 3600)).padStart(2, "0")}:${String(Math.floor(elapsed / 60) % 60).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader><CardTitle>Log time</CardTitle></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-[1fr_1fr_7rem_auto] sm:items-end">
          <Field label="Project">
            <Select value={proj} onValueChange={setProj}><SelectTrigger><SelectValue placeholder="project" /></SelectTrigger>
              <SelectContent>{projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select>
          </Field>
          <Field label="Category">
            <Select value={cat} onValueChange={setCat}><SelectTrigger><SelectValue placeholder="category" /></SelectTrigger>
              <SelectContent>{cats.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent></Select>
          </Field>
          <Field label="Minutes"><Input type="number" min={1} value={mins} onChange={(e) => setMins(e.target.value)} /></Field>
          <Button onClick={log}><Plus className="size-4" /> Log</Button>
        </CardContent>
        <CardContent className="flex items-center gap-3 pt-0">
          <Button variant={timer ? "destructive" : "secondary"} onClick={toggleTimer}>
            {timer ? <><Square className="size-4" /> Stop &amp; log</> : <><Play className="size-4" /> Start timer</>}
          </Button>
          {timer && <span className="font-mono text-lg font-bold tabular-nums">{clock}</span>}
          {timer && <span className="text-sm text-muted-foreground">running…</span>}
        </CardContent>
      </Card>

      {editing && <EntryEditor entry={editing} projects={projects} cats={cats}
        onDone={() => { setEditing(null); onChange(); }} />}

      <Card>
        <CardHeader><CardTitle>Recent entries</CardTitle></CardHeader>
        <CardContent className="grid gap-1.5">
          {entries.length === 0 && <p className="text-sm text-muted-foreground">No time logged in this range yet.</p>}
          {entries.slice(0, 12).map((e) => (
            <button key={e.id} onClick={() => setEditing(e)}
              className="flex items-center gap-3 rounded-md border px-3 py-2 text-left text-sm hover:border-primary">
              <span className="w-16 shrink-0 text-muted-foreground tabular-nums">{e.day.slice(5)}</span>
              <span className="min-w-0 flex-1 truncate"><b>{e.project_name}</b> · {e.category_name}</span>
              <span className="tabular-nums font-medium">{hrs(e.minutes)}</span>
            </button>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

const START_HR = 6, END_HR = 22, ROW = 48; // day grid: 6:00–22:00, px per hour
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
function shiftDay(iso: string, delta: number) {
  const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + delta); return d.toISOString().slice(0, 10);
}

// Edit or delete one entry — shared by the Log list and the Calendar. A blank
// time unschedules it (removes it from the grid).
function EntryEditor({ entry, projects, cats, onDone }:
  { entry: Entry; projects: Project[]; cats: Category[]; onDone: () => void }) {
  const [proj, setProj] = useState(entry.project);
  const [cat, setCat] = useState(entry.category);
  const [mins, setMins] = useState(entry.minutes);
  const scheduled = typeof entry.start === "number" && entry.start >= 0;
  const [time, setTime] = useState(scheduled ? hhmm(entry.start!) : "");
  async function save() {
    const start = time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) : -1;
    await api(`/entries/${entry.id}`, "PATCH", { project: proj, category: cat, minutes: Math.max(5, mins), start });
    onDone();
  }
  return (
    <Card className="border-primary">
      <CardHeader><CardTitle>Edit entry · {entry.day}</CardTitle></CardHeader>
      <CardContent className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs text-muted-foreground">Project
          <Select value={proj} onValueChange={setProj}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>{projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select></label>
        <label className="grid gap-1 text-xs text-muted-foreground">Category
          <Select value={cat} onValueChange={setCat}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>{cats.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent></Select></label>
        <label className="grid gap-1 text-xs text-muted-foreground">Minutes
          <Input className="w-24" type="number" min={5} step={5} value={mins}
            onChange={(e) => setMins(Math.max(5, Number(e.target.value) || 5))} /></label>
        <label className="grid gap-1 text-xs text-muted-foreground">Time (blank = unscheduled)
          <Input className="w-28" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></label>
        <Button onClick={save}>Save</Button>
        <Button variant="destructive" onClick={async () => { await api(`/entries/${entry.id}`, "DELETE"); onDone(); }}>Delete</Button>
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
      </CardContent>
    </Card>
  );
}

function CalendarTab({ projects, cats, onChange }:
  { projects: Project[]; cats: Category[]; onChange: () => void }) {
  const [date, setDate] = useState(today());
  const [items, setItems] = useState<Entry[]>([]);
  // add.at = minutes-from-midnight (start); add.mins = duration.
  const [add, setAdd] = useState<{ at: number; mins: number } | null>(null);
  // drag.start / drag.cur = minutes-from-START while dragging out a range.
  const [drag, setDrag] = useState<{ start: number; cur: number } | null>(null);
  const [editing, setEditing] = useState<Entry | null>(null);
  const [proj, setProj] = useState(""); const [cat, setCat] = useState("");
  const gridRef = useRef<HTMLDivElement>(null);
  const projColor = (id: string) => COLORS[Math.max(0, projects.findIndex((p) => p.id === id)) % COLORS.length];
  const SPAN = (END_HR - START_HR) * 60;

  async function load() { setItems((await api<{ entries: Entry[] }>(`/entries?from=${date}&to=${date}`)).data.entries || []); }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [date]);
  useEffect(() => { if (!proj && projects[0]) setProj(projects[0].id); }, [projects]);
  useEffect(() => { if (!cat && cats[0]) setCat(cats[0].id); }, [cats]);

  const scheduled = items.filter((e) => typeof e.start === "number" && e.start >= 0);
  const unscheduled = items.filter((e) => !(typeof e.start === "number" && e.start >= 0));

  // pointer Y -> minutes-from-START, snapped to 5-minute steps.
  const snapY = (clientY: number) => {
    const rect = gridRef.current!.getBoundingClientRect();
    const m = Math.round(((clientY - rect.top) / ROW * 60) / 5) * 5;
    return Math.min(SPAN, Math.max(0, m));
  };

  // Drag to sweep out a range (5-min steps); a plain tap = a 60-min block.
  function onGridPointerDown(e: React.PointerEvent) {
    if ((e.target as HTMLElement).closest("button")) return; // let a block handle its own click
    const start = snapY(e.clientY);
    setAdd(null); setEditing(null);
    setDrag({ start, cur: start });
    const move = (ev: PointerEvent) => setDrag({ start, cur: snapY(ev.clientY) });
    const up = (ev: PointerEvent) => {
      const c = snapY(ev.clientY);
      const a = Math.min(start, c), b = Math.max(start, c);
      const mins = b - a < 5 ? 60 : b - a; // no real drag -> default hour
      setAdd({ at: START_HR * 60 + a, mins });
      setDrag(null);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  async function save() {
    if (!add || !proj || !cat) return;
    await api("/entries", "POST", { project: proj, category: cat, minutes: add.mins, day: date, start: add.at });
    setAdd(null); await load(); onChange();
  }
  const openEdit = (e: Entry) => { setAdd(null); setEditing(e); };

  // the preview block (live during drag, or the pending add).
  const ghost = drag
    ? { top: Math.min(drag.start, drag.cur) / 60 * ROW, h: Math.max(8, Math.abs(drag.cur - drag.start) / 60 * ROW),
        label: `${hhmm(START_HR * 60 + Math.min(drag.start, drag.cur))}–${hhmm(START_HR * 60 + Math.max(drag.start, drag.cur))}` }
    : add
      ? { top: (add.at / 60 - START_HR) * ROW, h: Math.max(8, add.mins / 60 * ROW),
          label: `${hhmm(add.at)}–${hhmm(add.at + add.mins)}` }
      : null;

  return (
    <div className="grid gap-4">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 pt-4">
          <Button variant="outline" size="icon" onClick={() => setDate(shiftDay(date, -1))}>‹</Button>
          <Input type="date" className="w-40" value={date} onChange={(e) => setDate(e.target.value)} />
          <Button variant="outline" size="icon" onClick={() => setDate(shiftDay(date, 1))}>›</Button>
          <Button variant="ghost" onClick={() => setDate(today())}>Today</Button>
          <div className="flex-1" />
          <span className="text-sm text-muted-foreground">tap for 1h · drag to set the range</span>
        </CardContent>
      </Card>

      {editing && <EntryEditor entry={editing} projects={projects} cats={cats}
        onDone={() => { setEditing(null); load(); onChange(); }} />}

      {add && !editing && (
        <Card className="border-primary">
          <CardHeader><CardTitle>Add {hhmm(add.at)}–{hhmm(add.at + add.mins)} · {hrs(add.mins)}</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap items-end gap-2">
            <Select value={proj} onValueChange={setProj}><SelectTrigger className="w-36"><SelectValue placeholder="project" /></SelectTrigger>
              <SelectContent>{projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select>
            <Select value={cat} onValueChange={setCat}><SelectTrigger className="w-36"><SelectValue placeholder="category" /></SelectTrigger>
              <SelectContent>{cats.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent></Select>
            <Input className="w-24" type="number" min={5} step={5} value={add.mins}
              onChange={(e) => setAdd({ at: add.at, mins: Math.max(5, Number(e.target.value) || 5) })} />
            <Button onClick={save}>Save</Button>
            <Button variant="ghost" onClick={() => setAdd(null)}>Cancel</Button>
          </CardContent>
        </Card>
      )}

      {unscheduled.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Unscheduled</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {unscheduled.map((e) => (
              <button key={e.id} onClick={() => openEdit(e)} className="rounded-md px-2 py-1 text-xs font-medium text-white"
                style={{ background: projColor(e.project) }}>{e.project_name} · {e.category_name} · {hrs(e.minutes)}</button>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="pt-4">
          <div className="flex">
            <div className="w-12 shrink-0 select-none">
              {Array.from({ length: END_HR - START_HR }, (_, i) => (
                <div key={i} style={{ height: ROW }} className="-mt-2 pr-2 text-right text-xs text-muted-foreground">{START_HR + i}:00</div>
              ))}
            </div>
            <div ref={gridRef} data-testid="daygrid"
              className="relative flex-1 cursor-pointer touch-none select-none rounded-md border"
              style={{ height: (END_HR - START_HR) * ROW }} onPointerDown={onGridPointerDown}>
              {Array.from({ length: END_HR - START_HR }, (_, i) => (
                <div key={i} style={{ top: i * ROW, height: ROW }} className="absolute inset-x-0 border-t border-border/60" />
              ))}
              {ghost && (
                <div className="pointer-events-none absolute inset-x-1 z-10 rounded-md border-2 border-dashed border-primary bg-primary/20 px-2 py-0.5 text-xs font-medium text-primary"
                  style={{ top: ghost.top, height: ghost.h }}>{ghost.label}</div>
              )}
              {(() => {
                const sorted = [...scheduled].sort((a, b) => a.start! - b.start!);
                const cols: number[] = [];
                const placed = sorted.map((e) => {
                  const end = e.start! + e.minutes;
                  let col = cols.findIndex((cEnd) => cEnd <= e.start!);
                  if (col === -1) { col = cols.length; cols.push(end); }
                  else { cols[col] = end; }
                  return { e, col, end };
                });
                return placed.map(({ e, col, end }) => {
                  const overlapCols = Math.max(1, ...placed.filter((p) => p.e.start! < end && p.end > e.start!).map((p) => p.col + 1));
                  const top = Math.max(0, ((e.start! / 60) - START_HR) * ROW);
                  const h = Math.max(22, (e.minutes / 60) * ROW - 2);
                  const leftPct = (col / overlapCols) * 100;
                  const widthPct = 100 / overlapCols;
                  return (
                    <button key={e.id} onClick={(ev) => { ev.stopPropagation(); openEdit(e); }}
                      className="absolute flex flex-col items-start justify-start overflow-hidden rounded-md px-2 py-1 text-left text-xs font-medium text-white shadow ring-1 ring-black/20"
                      style={{ top, height: h, left: `calc(${leftPct}% + 2px)`, width: `calc(${widthPct}% - 4px)`, background: projColor(e.project) }}>
                      <div className="truncate">{e.project_name} · {e.category_name}</div>
                      <div className="opacity-80">{hhmm(e.start!)} · {hrs(e.minutes)}</div>
                    </button>
                  );
                });
              })()}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function ReportsTab({ report, range, setRange, scopeAll, setScopeAll, canSeeAll, onPdf }:
  { report: Report | null; range: RangeKind; setRange: (r: RangeKind) => void;
    scopeAll: boolean; setScopeAll: (b: boolean) => void; canSeeAll: boolean; onPdf: () => void }) {
  const r = report;
  const projData = useMemo(() => (r?.by_project || []).map((p, i) => ({ name: p.name, value: p.minutes, fill: COLORS[i % COLORS.length] })), [r]);
  return (
    <div className="grid gap-4">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 pt-4">
          <Seg options={[["week", "Week"], ["month", "Month"], ["year", "Year"]]} value={range} onChange={(v) => setRange(v as RangeKind)} />
          <div className="flex-1" />
          {canSeeAll && <Seg options={[["me", "Mine"], ["all", "Everyone"]]} value={scopeAll ? "all" : "me"} onChange={(v) => setScopeAll(v === "all")} icon={<Users className="size-3.5" />} />}
          <Button variant="outline" size="sm" onClick={onPdf}><Download className="size-4" /> PDF</Button>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>By project {r?.scope === "all" ? "· team" : ""}</CardTitle></CardHeader>
          <CardContent className="flex items-center gap-3">
            <div className="h-40 w-40 shrink-0">
              <ResponsiveContainer>
                <PieChart>
                  <Pie data={projData.length ? projData : [{ name: "—", value: 1, fill: "hsl(var(--muted))" }]}
                    dataKey="value" nameKey="name" innerRadius={44} outerRadius={72} paddingAngle={2} stroke="none">
                    {projData.map((d, i) => <Cell key={i} fill={d.fill} />)}
                  </Pie>
                  <Tooltip formatter={(v: number) => hrs(v)} contentStyle={tip} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-3xl font-extrabold">{hrs(r?.total_minutes || 0)}</div>
              <div className="mb-2 text-sm text-muted-foreground">total logged</div>
              <div className="grid gap-1">
                {(r?.by_project || []).map((p, i) => (
                  <div key={p.project} className="flex items-center gap-2 text-sm">
                    <span className="size-3 shrink-0 rounded" style={{ background: COLORS[i % COLORS.length] }} />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <span className="text-muted-foreground tabular-nums">{hrs(p.minutes)}</span>
                  </div>
                ))}
                {!projData.length && <span className="text-sm text-muted-foreground">Nothing logged in this range.</span>}
              </div>
            </div>
          </CardContent>
        </Card>

        <ChartCard title="By category" data={(r?.by_category || []).map((c) => ({ label: c.key, minutes: c.minutes }))} />
      </div>

      <ChartCard title="By day" data={(r?.by_day || []).map((d) => ({ label: d.day.slice(5), minutes: d.minutes }))} vertical />
      {r?.by_user && <ChartCard title="By person (team)" data={r.by_user.map((u) => ({ label: u.key, minutes: u.minutes }))} />}
    </div>
  );
}

function CalendarWithWeek({ projects, cats, onChange }: { projects: Project[]; cats: Category[]; onChange: () => void }) {
  const [mode, setMode] = useState<"week" | "day">("week");
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-end gap-1">
        <Button variant={mode === "week" ? "default" : "outline"} size="sm" onClick={() => setMode("week")}>Week</Button>
        <Button variant={mode === "day" ? "default" : "outline"} size="sm" onClick={() => setMode("day")}>Day</Button>
      </div>
      {mode === "week" ? <WeekTab projects={projects} cats={cats} onChange={onChange} /> : <CalendarTab projects={projects} cats={cats} onChange={onChange} />}
    </div>
  );
}

function WeekTab({ projects, cats, onChange }: { projects: Project[]; cats: Category[]; onChange: () => void }) {
  const [anchor, setAnchor] = useState(today());
  const [entries, setEntries] = useState<Entry[]>([]);
  const [proj, setProj] = useState(projects[0]?.id || "");
  const [cat, setCat] = useState(cats[0]?.id || "");
  const [quickDay, setQuickDay] = useState<string | null>(null);
  const [quickStart, setQuickStart] = useState(540);
  const [quickMins, setQuickMins] = useState("60");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ day: string; start: number; cur: number } | null>(null);
  const [timer, setTimer] = useState<Timer | null>(null);

  const reloadWeek = () => {
    api<{ entries: Entry[] }>(`/entries?from=${days[0]}&to=${days[6]}`).then((r) => {
      if (r.ok) setEntries(r.data.entries);
    });
  };

  const days = useMemo(() => {
    const d = new Date(anchor + "T00:00:00");
    const day = (d.getDay() + 6) % 7; // Mon = 0
    d.setDate(d.getDate() - day);
    return Array.from({ length: 7 }, (_, i) => {
      const cur = new Date(d);
      cur.setDate(d.getDate() + i);
      return cur.toISOString().slice(0, 10);
    });
  }, [anchor]);

  useEffect(() => {
    reloadWeek();
    api<{ timer: Timer | null }>("/timer").then((r) => { if (r.ok) setTimer(r.data.timer); });
  }, [days]);

  const startTimer = async () => {
    const p = proj || projects[0]?.id;
    const c = cat || cats[0]?.id;
    if (!p || !c) return;
    const r = await api<{ timer: Timer }>("/timer/start", "POST", { project: p, category: c, note: "" });
    if (r.ok) setTimer(r.data.timer);
  };

  const stopTimer = async () => {
    const r = await api("/timer/stop", "POST", {});
    if (r.ok) { setTimer(null); reloadWeek(); onChange(); }
  };

  const saveQuick = async () => {
    const p = proj || projects[0]?.id;
    const c = cat || cats[0]?.id;
    if (!quickDay || !p || !c) return;
    const body = { project: p, category: c, day: quickDay, start: quickStart, minutes: Number(quickMins) || 60, note: "" };
    const r = editingId
      ? await api(`/entries/${editingId}`, "PATCH", body)
      : await api("/entries", "POST", body);
    if (r.ok) { setQuickDay(null); setEditingId(null); reloadWeek(); onChange(); }
  };

  const deleteQuick = async () => {
    if (!editingId) return;
    const r = await api(`/entries/${editingId}`, "DELETE");
    if (r.ok) { setQuickDay(null); setEditingId(null); reloadWeek(); onChange(); }
  };

  const shiftWeek = (delta: number) => {
    const d = new Date(anchor + "T00:00:00");
    d.setDate(d.getDate() + delta * 7);
    setAnchor(d.toISOString().slice(0, 10));
  };

  const totalMins = entries.reduce((s, e) => s + e.minutes, 0);
  const START_HR = 6;
  const END_HR = 22;
  const ROW = 40;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => shiftWeek(-1)}>Prev</Button>
          <span className="text-sm font-medium">{days[0]} – {days[6]}</span>
          <Button variant="outline" size="sm" onClick={() => shiftWeek(1)}>Next</Button>
          <Button variant="ghost" size="sm" onClick={() => setAnchor(today())}>This week</Button>
        </div>
        <div className="flex items-center gap-2">
          {timer ? (
            <Button size="sm" variant="destructive" onClick={stopTimer}><Square className="mr-1 size-3.5" /> Stop Timer</Button>
          ) : (
            <Button size="sm" onClick={startTimer}><Play className="mr-1 size-3.5" /> Start Timer</Button>
          )}
          <Badge variant="secondary">Total: {hrs(totalMins)}</Badge>
        </div>
      </div>
      {quickDay && (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-2 p-3 text-xs">
            <span className="font-medium">Add {quickDay} · {Math.floor(quickStart / 60)}:{String(quickStart % 60).padStart(2, "0")}:</span>
            <Select value={proj || projects[0]?.id || ""} onValueChange={setProj}>
              <SelectTrigger className="h-8 w-40"><SelectValue placeholder="Project" /></SelectTrigger>
              <SelectContent>{projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={cat || cats[0]?.id || ""} onValueChange={setCat}>
              <SelectTrigger className="h-8 w-36"><SelectValue placeholder="Category" /></SelectTrigger>
              <SelectContent>{cats.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
            </Select>
            <Input className="h-8 w-20" type="number" value={quickMins} onChange={(e) => setQuickMins(e.target.value)} placeholder="mins" />
            <Button size="sm" onClick={saveQuick}>{editingId ? "Update" : "Save"}</Button>
            {editingId && <Button size="sm" variant="destructive" onClick={deleteQuick}>Delete</Button>}
            <Button size="sm" variant="ghost" onClick={() => { setQuickDay(null); setEditingId(null); }}>Cancel</Button>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardContent className="overflow-x-auto p-3">
          <div className="min-w-[700px]">
            <div className="grid grid-cols-[3rem_repeat(7,minmax(0,1fr))] border-b border-border pb-2 text-center text-xs font-medium">
              <div />
              {days.map((day) => {
                const dayMins = entries.filter((e) => e.day === day).reduce((s, e) => s + e.minutes, 0);
                return (
                  <div key={day} className={day === today() ? "text-primary" : "text-muted-foreground"}>
                    <div>{day.slice(5)}</div>
                    <div className="text-[11px] opacity-80">{hrs(dayMins)}</div>
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-[3rem_repeat(7,minmax(0,1fr))]">
              <div className="relative" style={{ height: (END_HR - START_HR) * ROW }}>
                {Array.from({ length: END_HR - START_HR }, (_, i) => (
                  <div key={i} style={{ height: ROW }} className="pr-2 text-right text-[11px] text-muted-foreground">{START_HR + i}:00</div>
                ))}
              </div>
              {days.map((day) => {
                const dayScheduled = entries.filter((e) => e.day === day && e.start != null);
                const sorted = [...dayScheduled].sort((a, b) => a.start! - b.start!);
                const cols: number[] = [];
                const placed = sorted.map((e) => {
                  const end = e.start! + e.minutes;
                  let col = cols.findIndex((cEnd) => cEnd <= e.start!);
                  if (col === -1) { col = cols.length; cols.push(end); }
                  else { cols[col] = end; }
                  return { e, col, end };
                });
                const snap = (y: number, rect: DOMRect) => {
                  const raw = START_HR * 60 + ((y - rect.top) / ROW) * 60;
                  return Math.max(START_HR * 60, Math.min(END_HR * 60, Math.round(raw / 15) * 15));
                };
                const ghost = drag && drag.day === day ? {
                  top: (Math.min(drag.start, drag.cur) / 60 - START_HR) * ROW,
                  h: Math.max(12, (Math.abs(drag.cur - drag.start) / 60) * ROW),
                } : quickDay === day ? {
                  top: (quickStart / 60 - START_HR) * ROW,
                  h: Math.max(12, ((Number(quickMins) || 60) / 60) * ROW),
                } : null;
                return (
                  <div key={day} className="relative select-none border-l border-border/60" style={{ height: (END_HR - START_HR) * ROW }}
                    onPointerDown={(ev) => {
                      const rect = ev.currentTarget.getBoundingClientRect();
                      const m = snap(ev.clientY, rect);
                      ev.currentTarget.setPointerCapture(ev.pointerId);
                      setDrag({ day, start: m, cur: m + 30 });
                    }}
                    onPointerMove={(ev) => {
                      if (!drag || drag.day !== day) return;
                      const rect = ev.currentTarget.getBoundingClientRect();
                      setDrag({ ...drag, cur: snap(ev.clientY, rect) });
                    }}
                    onPointerUp={() => {
                      if (!drag || drag.day !== day) return;
                      const s = Math.min(drag.start, drag.cur);
                      const mins = Math.max(15, Math.abs(drag.cur - drag.start));
                      setQuickDay(day);
                      setQuickStart(s);
                      setQuickMins(String(mins));
                      setDrag(null);
                    }}>
                    {Array.from({ length: END_HR - START_HR }, (_, i) => (
                      <div key={i} style={{ top: i * ROW, height: ROW }} className="absolute inset-x-0 border-t border-border/40" />
                    ))}
                    {ghost && (
                      <div className="pointer-events-none absolute inset-x-0.5 z-10 rounded border-2 border-dashed border-primary bg-primary/20"
                        style={{ top: ghost.top, height: ghost.h }} />
                    )}
                    {placed.map(({ e, col, end }) => {
                      const overlapCols = Math.max(1, ...placed.filter((p) => p.e.start! < end && p.end > e.start!).map((p) => p.col + 1));
                      const top = Math.max(0, ((e.start! / 60) - START_HR) * ROW);
                      const h = Math.max(20, (e.minutes / 60) * ROW - 2);
                      const leftPct = (col / overlapCols) * 100;
                      const widthPct = 100 / overlapCols;
                      return (
                        <button key={e.id}
                          onPointerDown={(ev) => ev.stopPropagation()}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setEditingId(e.id);
                            setQuickDay(e.day);
                            setQuickStart(e.start ?? 540);
                            setQuickMins(String(e.minutes));
                            setProj(e.project);
                            setCat(e.category);
                          }}
                          className="absolute flex flex-col items-start justify-start overflow-hidden rounded px-1.5 py-0.5 text-left text-[11px] font-medium text-white shadow ring-1 ring-black/20"
                          style={{ top, height: h, left: `calc(${leftPct}% + 1px)`, width: `calc(${widthPct}% - 2px)`, background: COLORS[Math.abs(e.project.split("").reduce((a, c) => a + c.charCodeAt(0), 0)) % COLORS.length] }}>
                          <div className="truncate">{e.project_name}</div>
                          <div className="truncate opacity-80">{hrs(e.minutes)}</div>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

const tip = { background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12, color: "hsl(var(--foreground))" };
const tipItem = { color: "hsl(var(--foreground))" };
const tipLabel = { color: "hsl(var(--muted-foreground))" };

function ChartCard({ title, data, vertical }: { title: string; data: { label: string; minutes: number }[]; vertical?: boolean }) {
  return (
    <Card>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent>
        {data.length === 0 ? <p className="text-sm text-muted-foreground">Nothing here yet.</p> : (
          <div className="h-52">
            <ResponsiveContainer>
              {vertical ? (
                <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} interval="preserveStartEnd" />
                  <YAxis tickFormatter={(v) => (v / 60).toFixed(0)} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                  <Tooltip formatter={(v: number) => hrs(v)} contentStyle={tip} itemStyle={tipItem} labelStyle={tipLabel} cursor={{ fill: "hsl(var(--muted))" }} />
                  <Bar dataKey="minutes" fill="#6366f1" radius={[4, 4, 0, 0]} />
                </BarChart>
              ) : (
                <BarChart data={data} layout="vertical" margin={{ top: 4, right: 12, bottom: 0, left: 8 }}>
                  <XAxis type="number" orientation="top" tickFormatter={(v) => hrs(v)} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                  <YAxis type="category" dataKey="label" width={90} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                  <Tooltip formatter={(v: number) => hrs(v)} contentStyle={tip} itemStyle={tipItem} labelStyle={tipLabel} cursor={{ fill: "hsl(var(--muted))" }} />
                  <Bar dataKey="minutes" radius={[0, 4, 4, 0]}>
                    {data.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                  </Bar>
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AdminTab({ projects, onChange }: { projects: Project[]; onChange: () => void }) {
  const [pkey, setPkey] = useState(""); const [pname, setPname] = useState("");
  const [cname, setCname] = useState("");
  const [mproj, setMproj] = useState(""); const [memail, setMemail] = useState(""); const [mrole, setMrole] = useState("member");
  const [members, setMembers] = useState<{ email: string; role: string }[]>([]);
  useEffect(() => { if (!mproj && projects[0]) setMproj(projects[0].id); }, [projects]);
  useEffect(() => { if (mproj) api<{ members: any[] }>(`/projects/${mproj}/members`).then((r) => setMembers(r.data.members || [])); }, [mproj]);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>New project</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Input className="w-28" placeholder="KEY" value={pkey} onChange={(e) => setPkey(e.target.value)} />
          <Input className="min-w-0 flex-1" placeholder="name" value={pname} onChange={(e) => setPname(e.target.value)} />
          <Button onClick={async () => { await api("/projects", "POST", { key: pkey, name: pname }); setPkey(""); setPname(""); onChange(); }}>Add</Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>New category</CardTitle></CardHeader>
        <CardContent className="flex gap-2">
          <Input className="min-w-0 flex-1" placeholder="engineering" value={cname} onChange={(e) => setCname(e.target.value)} />
          <Button onClick={async () => { await api("/categories", "POST", { name: cname }); setCname(""); onChange(); }}>Add</Button>
        </CardContent>
      </Card>
      <Card className="md:col-span-2">
        <CardHeader><CardTitle>Project membership</CardTitle></CardHeader>
        <CardContent className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select value={mproj} onValueChange={setMproj}><SelectTrigger className="w-40"><SelectValue placeholder="project" /></SelectTrigger>
              <SelectContent>{projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select>
            <Input className="min-w-0 flex-1" placeholder="user email" value={memail} onChange={(e) => setMemail(e.target.value)} />
            <Select value={mrole} onValueChange={setMrole}><SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="member">member</SelectItem><SelectItem value="lead">lead</SelectItem></SelectContent></Select>
            <Button onClick={async () => {
              await api(`/projects/${mproj}/members`, "POST", { email: memail, role: mrole });
              setMemail(""); const r = await api<{ members: any[] }>(`/projects/${mproj}/members`); setMembers(r.data.members || []);
            }}>Add member</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {members.map((m, i) => <Badge key={i} className={m.role === "lead" ? "bg-primary/15 text-primary" : ""}>{m.email} · {m.role}</Badge>)}
            {!members.length && <span className="text-sm text-muted-foreground">No members yet — a lead sees the whole project.</span>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid gap-1 text-xs text-muted-foreground">{label}<span className="text-foreground">{children}</span></label>;
}
function Seg({ options, value, onChange, icon }:
  { options: [string, string][]; value: string; onChange: (v: string) => void; icon?: React.ReactNode }) {
  return (
    <div className="inline-flex rounded-lg bg-muted p-1">
      {options.map(([v, label]) => (
        <button key={v} onClick={() => onChange(v)}
          className={"inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-sm font-medium transition-colors " +
            (value === v ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>
          {value === v && icon}{label}
        </button>
      ))}
    </div>
  );
}
