import { useState } from "react"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { Json } from "@/lib/api"
import { Muted, Panel } from "./Panel"
import { money, num, usePoll, type Req } from "./util"

export default function Customers({ req }: { req: Req }) {
  const [customers, setCustomers] = useState<Json[]>([])
  const [search, setSearch] = useState("")

  usePoll(async () => {
    const r = await req("/api/customers")
    setCustomers((r.d && r.d.customers) || [])
  }, 10000)

  const q = search.trim().toLowerCase()
  const rows = customers.filter(
    (c) => !q || String(c.name || "").toLowerCase().includes(q) || String(c.email || "").toLowerCase().includes(q),
  )

  return (
    <section id="viewCustomers">
      <Panel
        title={
          <>
            Members <Muted id="customerCount">{`${rows.length} of ${customers.length}`}</Muted>
          </>
        }
        action={
          <Input
            id="customerSearch"
            placeholder="Search name or email"
            className="h-10 max-w-85 rounded-xl"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead className="num text-right">Orders</TableHead>
              <TableHead className="num text-right">Spend</TableHead>
              <TableHead className="num text-right">Stamps</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody id="customerTable">
            {rows.length ? (
              rows.map((c, i) => (
                <TableRow key={c.id ?? c.email ?? i} className="cust">
                  <TableCell className="font-bold">{c.name}</TableCell>
                  <TableCell>{c.email}</TableCell>
                  <TableCell className="num text-right tabular-nums">{num(c.orders)}</TableCell>
                  <TableCell className="num text-right tabular-nums">{money(c.spendCents)}</TableCell>
                  <TableCell className="num text-right tabular-nums">{num(c.stamps)}</TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={5} className="text-muted-foreground">
                  No members match.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Panel>
    </section>
  )
}
