'use client';

import { useState } from 'react';
import { api } from '@/lib/trpc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { Loader2, Play, Scale } from 'lucide-react';

const pkr = (minor: number | null | undefined) =>
  minor === null || minor === undefined
    ? '—'
    : `PKR ${(minor / 100).toLocaleString('en-PK', { maximumFractionDigits: 2 })}`;

export default function AdminReconciliationPage() {
  const utils = api.useUtils();
  const [status, setStatus] = useState<string>('OPEN');
  const [severity, setSeverity] = useState<string>('ALL');
  const [notes, setNotes] = useState<Record<string, string>>({});

  const summary = api.ops.reconciliation.summary.useQuery();
  const items = api.ops.reconciliation.items.useQuery({
    limit: 50,
    status: status as 'OPEN' | 'RESOLVED' | 'IGNORED',
    severity: severity === 'ALL' ? undefined : (severity as 'INFO' | 'WARNING' | 'CRITICAL'),
  });
  const report = api.ops.reconciliation.paymentsReport.useQuery({ days: 30 });

  const invalidate = () => {
    utils.ops.reconciliation.summary.invalidate();
    utils.ops.reconciliation.items.invalidate();
  };
  const runNow = api.ops.reconciliation.runNow.useMutation({
    onSuccess: (r) => {
      toast.success(`Checked: ${r.findings} findings (${r.created} new, ${r.refreshed} refreshed)`);
      invalidate();
    },
    onError: (e) => toast.error(e.message || 'Reconciliation run failed'),
  });
  const resolve = api.ops.reconciliation.resolveItem.useMutation({
    onSuccess: () => { toast.success('Item updated'); invalidate(); },
    onError: (e) => toast.error(e.message || 'Could not update item'),
  });

  const cod = summary.data?.codOutstanding;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Scale className="h-6 w-6" /> Reconciliation
          </h1>
          <p className="text-sm text-muted-foreground">
            Internal payment/COD/store-credit checks. Read-and-flag only — resolving an
            item never changes an order; fix the underlying record, then resolve with a note.
          </p>
        </div>
        <Button disabled={runNow.isPending} onClick={() => runNow.mutate()}>
          {runNow.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Play className="h-4 w-4 mr-2" />}
          Run checks now
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border p-3 text-sm">
          <p className="font-semibold">Unremitted COD cash</p>
          <p className="text-lg">{cod ? pkr(cod.totalMinor) : '—'}</p>
          <p className="text-muted-foreground">{cod?.count ?? 0} delivered orders awaiting courier settlement</p>
        </div>
        <div className="rounded-lg border p-3 text-sm">
          <p className="font-semibold">COD aging</p>
          {cod && Object.entries(cod.byBucket).map(([bucket, v]) => (
            <p key={bucket} className="text-muted-foreground">{bucket} days: {pkr(v.totalMinor)} ({v.count})</p>
          ))}
        </div>
        <div className="rounded-lg border p-3 text-sm">
          <p className="font-semibold">Open items</p>
          <p className="text-muted-foreground">
            Critical {summary.data?.openBySeverity.CRITICAL ?? 0} · Warning{' '}
            {summary.data?.openBySeverity.WARNING ?? 0} · Info {summary.data?.openBySeverity.INFO ?? 0}
          </p>
          <p className="text-muted-foreground">Stuck prepaid orders: {summary.data?.stuckPrepaidCount ?? 0}</p>
        </div>
        <div className="rounded-lg border p-3 text-sm">
          <p className="font-semibold">Payments (30 days)</p>
          {report.data?.rows.length ? (
            report.data.rows.map((r) => (
              <p key={`${r.gateway}-${r.status}`} className="text-muted-foreground">
                {r.gateway} {r.status}: {r.count} · PKR {Number(r.amount).toLocaleString('en-PK')}
              </p>
            ))
          ) : (
            <p className="text-muted-foreground">No gateway transactions in period.</p>
          )}
        </div>
      </div>

      {cod && Object.keys(cod.byCourier).length > 0 && (
        <p className="text-sm text-muted-foreground">
          By courier:{' '}
          {Object.entries(cod.byCourier)
            .map(([courier, v]) => `${courier} ${pkr(v.totalMinor)} (${v.count})`)
            .join(' · ')}
        </p>
      )}

      <Card>
        <CardContent className="pt-6 grid gap-3 sm:grid-cols-2">
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {['OPEN', 'RESOLVED', 'IGNORED'].map((s) => (
                <SelectItem key={s} value={s}>{s}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={severity} onValueChange={setSeverity}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {['ALL', 'CRITICAL', 'WARNING', 'INFO'].map((s) => (
                <SelectItem key={s} value={s}>{s === 'ALL' ? 'All severities' : s}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-lg">Items</CardTitle></CardHeader>
        <CardContent>
          {items.isLoading ? (
            <Loader2 className="h-6 w-6 animate-spin" />
          ) : items.error ? (
            <p className="text-sm text-red-400">{items.error.message}</p>
          ) : !items.data || items.data.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No {status.toLowerCase()} items. Run the checks to scan orders, payments and store credit.
            </p>
          ) : (
            <div className="space-y-3">
              {items.data.items.map((item) => {
                const detail = (item.detail ?? {}) as Record<string, unknown>;
                return (
                  <div key={item.id} className="rounded-lg border p-3 text-sm space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={item.severity === 'CRITICAL' ? 'destructive' : 'secondary'}>
                        {item.severity}
                      </Badge>
                      <span className="font-mono text-xs">{item.checkType}</span>
                      {typeof detail.orderNumber === 'string' && (
                        <span className="font-mono text-xs">{detail.orderNumber}</span>
                      )}
                      <span className="text-muted-foreground">
                        expected {pkr(item.expectedMinor)} · actual {pkr(item.actualMinor)}
                      </span>
                      <span className="ml-auto text-xs text-muted-foreground">
                        {new Date(item.createdAt).toLocaleString('en-PK')}
                      </span>
                    </div>
                    <pre className="overflow-auto rounded bg-black/40 p-2 text-xs">
                      {JSON.stringify(detail, null, 2)}
                    </pre>
                    {item.status === 'OPEN' ? (
                      <div className="flex flex-wrap gap-2">
                        <Input
                          className="flex-1 min-w-52"
                          placeholder="Resolution note (required)"
                          value={notes[item.id] ?? ''}
                          onChange={(e) => setNotes({ ...notes, [item.id]: e.target.value })}
                        />
                        <Button
                          size="sm" disabled={resolve.isPending || (notes[item.id] ?? '').trim().length < 3}
                          onClick={() => resolve.mutate({ id: item.id, status: 'RESOLVED', note: notes[item.id].trim() })}
                        >
                          Resolve
                        </Button>
                        {item.severity !== 'CRITICAL' && (
                          <Button
                            size="sm" variant="outline"
                            disabled={resolve.isPending || (notes[item.id] ?? '').trim().length < 3}
                            onClick={() => resolve.mutate({ id: item.id, status: 'IGNORED', note: notes[item.id].trim() })}
                          >
                            Ignore
                          </Button>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        {item.status}{item.resolutionNote ? `: ${item.resolutionNote}` : ''}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {summary.data && summary.data.lastRuns.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Last run {new Date(summary.data.lastRuns[0].createdAt).toLocaleString('en-PK')} ·{' '}
          {JSON.stringify(summary.data.lastRuns[0].totals)}
        </p>
      )}
    </div>
  );
}
