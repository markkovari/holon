import { useState } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { Json } from "@/lib/api"
import { cn } from "@/lib/utils"
import { Panel } from "./Panel"
import { usePoll, type Req } from "./util"

export default function StaffTab({ req }: { req: Req }) {
  const [staff, setStaff] = useState<Json[]>([])
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [role, setRole] = useState("barista")

  const load = async () => {
    const r = await req("/api/staff")
    setStaff((r.d && r.d.staff) || [])
  }
  usePoll(load, 10000)

  const add = async () => {
    if (!name.trim() || !email.trim() || !password) return toast("Fill in name, email and a temporary password")
    const r = await req("/api/staff", { method: "POST", body: { name: name.trim(), email: email.trim(), password, role } })
    if (!r.ok) return toast(r.d.error || "Could not add that person")
    const added = name.trim()
    setName("")
    setEmail("")
    setPassword("")
    toast(`${added} added as ${role}`)
    await load()
  }

  return (
    <section id="viewStaff" className="grid gap-4 lg:grid-cols-2">
      <Panel title="Team">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody id="staffList">
            {staff.length ? (
              staff.map((s, i) => (
                <TableRow key={s.email ?? i}>
                  <TableCell className="font-bold">{s.name}</TableCell>
                  <TableCell>{s.email}</TableCell>
                  <TableCell>
                    <Badge
                      variant="neutral"
                      className={cn("role-pill rounded-full font-extrabold", s.role === "owner" ? "owner bg-accent text-accent-foreground" : "bg-info-container text-on-info-container")}
                    >
                      {String(s.role || "").toUpperCase()}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={3} className="text-muted-foreground">
                  No staff yet.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Panel>

      <Panel title="Add a team member">
        <div className="flex flex-col gap-3">
          <Input id="staffName" placeholder="Name" className="h-11 rounded-xl" value={name} onChange={(e) => setName(e.target.value)} />
          <Input id="staffEmail" type="email" placeholder="Email" className="h-11 rounded-xl" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input
            id="staffPassword"
            type="password"
            placeholder="Temporary password"
            autoComplete="new-password"
            className="h-11 rounded-xl"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Select value={role} onValueChange={(v) => v && setRole(v)}>
            <SelectTrigger id="staffRole" className="h-11 w-full rounded-xl">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="rounded-xl">
              <SelectItem value="barista">Barista</SelectItem>
              <SelectItem value="owner">Owner</SelectItem>
            </SelectContent>
          </Select>
          <Button id="addStaff" size="lg" className="h-11 rounded-xl shadow-md" onClick={add}>
            {role === "owner" ? "Add owner" : "Add barista"}
          </Button>
        </div>
      </Panel>
    </section>
  )
}
