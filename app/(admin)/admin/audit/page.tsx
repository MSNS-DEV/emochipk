'use client';

import { useState } from 'react';
import { api } from '@/lib/trpc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Loader2, ScrollText } from 'lucide-react';

export default function AdminAuditPage() {
  const [entityType, setEntityType] = useState('');
  const [entityId, setEntityId] = useState('');
  const [action, setAction] = useState('');
  const [cursor, setCursor] = useState<string | undefined>(undefined);

  const { data, isLoading, error } = api.ops.audit.list.useQuery({
    limit: 50,
    cursor,
    entityType: entityType.trim() || undefined,
    entityId: entityId.trim() || undefined,
    action: action.trim() || undefined,
  });

  const reset = (fn: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setCursor(undefined);
    fn(e.target.value);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <ScrollText className="h-6 w-6" /> Audit Log
        </h1>
        <p className="text-sm text-muted-foreground">
          Append-only record of privileged changes. Values are redacted server-side;
          phone/email are masked. Admin only.
        </p>
      </div>

      <Card>
        <CardContent className="pt-6 grid gap-3 sm:grid-cols-3">
          <Input placeholder="Entity type (Order, User…)" value={entityType} onChange={reset(setEntityType)} />
          <Input placeholder="Entity ID" value={entityId} onChange={reset(setEntityId)} />
          <Input placeholder="Action (order.status_change…)" value={action} onChange={reset(setAction)} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-lg">Entries</CardTitle></CardHeader>
        <CardContent>
          {isLoading ? (
            <Loader2 className="h-6 w-6 animate-spin" />
          ) : error ? (
            <p className="text-sm text-red-400">{error.message}</p>
          ) : !data || data.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No audit entries match. Entries appear as admins change orders, users, notifications and reconciliation items.</p>
          ) : (
            <div className="space-y-3">
              {data.items.map((row) => (
                <details key={row.id} className="rounded-lg border p-3">
                  <summary className="cursor-pointer flex flex-wrap items-center gap-2 text-sm">
                    <Badge variant="outline">{row.action}</Badge>
                    <span className="font-mono text-xs">{row.entityType}:{row.entityId}</span>
                    <span className="text-muted-foreground">
                      {row.actorType}{row.actorRole ? ` · ${row.actorRole}` : ''}{row.source ? ` · ${row.source}` : ''}
                    </span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {new Date(row.createdAt).toLocaleString('en-PK')}
                    </span>
                  </summary>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2 text-xs">
                    <div>
                      <p className="font-semibold mb-1">Before</p>
                      <pre className="overflow-auto rounded bg-black/40 p-2">{JSON.stringify(row.before ?? {}, null, 2)}</pre>
                    </div>
                    <div>
                      <p className="font-semibold mb-1">After</p>
                      <pre className="overflow-auto rounded bg-black/40 p-2">{JSON.stringify(row.after ?? {}, null, 2)}</pre>
                    </div>
                  </div>
                  {row.reason && <p className="mt-2 text-xs text-muted-foreground">Reason: {row.reason}</p>}
                </details>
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
