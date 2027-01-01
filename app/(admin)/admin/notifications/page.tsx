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
import { BellRing, Loader2 } from 'lucide-react';

type Status = 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SKIPPED';

const statusVariant = (s: string) =>
  s === 'FAILED' ? 'destructive' : s === 'DELIVERED' || s === 'READ' ? 'default' : 'secondary';

export default function AdminNotificationLogsPage() {
  const utils = api.useUtils();
  const [status, setStatus] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState<string | undefined>(undefined);

  const summary = api.ops.notifications.summary.useQuery();
  const { data, isLoading, error } = api.ops.notifications.list.useQuery({
    limit: 50,
    cursor,
    status: status === 'ALL' ? undefined : (status as Status),
    search: search.trim() || undefined,
  });

  const resend = api.ops.notifications.resend.useMutation({
    onSuccess: () => {
      toast.success('Notification requeued');
      utils.ops.notifications.list.invalidate();
      utils.ops.notifications.summary.invalidate();
    },
    onError: (e) => toast.error(e.message || 'Could not resend'),
  });

  const counts = (label: string, c?: Record<string, number>) => (
    <div className="rounded-lg border p-3 text-sm">
      <p className="font-semibold">{label}</p>
      <p className="text-muted-foreground">
        Sent {(c?.SENT ?? 0) + (c?.DELIVERED ?? 0) + (c?.READ ?? 0)} · Queued {c?.QUEUED ?? 0} ·
        Failed {c?.FAILED ?? 0} · Skipped {c?.SKIPPED ?? 0}
      </p>
    </div>
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <BellRing className="h-6 w-6" /> Notification Log
        </h1>
        <p className="text-sm text-muted-foreground">
          Every queued/sent/failed customer notification. Recipients are masked.
          Sending is handled by the WhatsApp outbox worker; this page is the read model.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {counts('Today', summary.data?.today)}
        {counts('This month', summary.data?.month)}
        <div className="rounded-lg border p-3 text-sm">
          <p className="font-semibold">Failure rate (month)</p>
          <p className={summary.data && summary.data.monthFailureRate > 0.1 ? 'text-red-400' : 'text-muted-foreground'}>
            {summary.data ? `${(summary.data.monthFailureRate * 100).toFixed(1)}%` : '—'}
            {summary.data && summary.data.monthFailureRate > 0.1 ? ' · above 10% alert threshold' : ''}
          </p>
        </div>
      </div>

      <Card>
        <CardContent className="pt-6 grid gap-3 sm:grid-cols-2">
          <Select value={status} onValueChange={(v) => { setCursor(undefined); setStatus(v); }}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {['ALL', 'QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SKIPPED'].map((s) => (
                <SelectItem key={s} value={s}>{s === 'ALL' ? 'All statuses' : s}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            placeholder="Search order number or provider message ID"
            value={search}
            onChange={(e) => { setCursor(undefined); setSearch(e.target.value); }}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-lg">Log</CardTitle></CardHeader>
        <CardContent>
          {isLoading ? (
            <Loader2 className="h-6 w-6 animate-spin" />
          ) : error ? (
            <p className="text-sm text-red-400">{error.message}</p>
          ) : !data || data.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No notifications yet. Rows appear once order events enqueue notifications.</p>
          ) : (
            <div className="space-y-3">
              {data.items.map((row) => (
                <div key={row.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
                  <Badge variant={statusVariant(row.status)}>{row.status}</Badge>
                  <span className="font-mono text-xs">{row.event}</span>
                  <span className="text-muted-foreground">{row.channel} · {row.recipientMasked}</span>
                  {row.order?.orderNumber && <span className="font-mono text-xs">{row.order.orderNumber}</span>}
                  <span className="text-xs text-muted-foreground">
                    attempts {row.attempts} · {new Date(row.createdAt).toLocaleString('en-PK')}
                  </span>
                  {row.error && <span className="w-full text-xs text-red-400">{row.error}</span>}
                  {row.status === 'FAILED' && (
                    <Button
                      variant="outline" size="sm" className="ml-auto"
                      disabled={resend.isPending}
                      onClick={() => resend.mutate({ id: row.id })}
                    >
                      Resend
                    </Button>
                  )}
                </div>
              ))}
              {data.nextCursor && (
                <Button variant="outline" onClick={() => setCursor(data.nextCursor ?? undefined)}>
                  Load older entries
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
