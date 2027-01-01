'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/trpc';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';

interface StaffNumber {
  name: string;
  phone: string;
  role?: string;
  active: boolean;
}

export default function AdminNotificationSettingsPage() {
  const utils = api.useUtils();
  const { data, isLoading } = api.notification.getSettings.useQuery();
  const { data: logData } = api.notification.listLogs.useQuery({ limit: 50 });

  const [enabled, setEnabled] = useState(false);
  const [toggles, setToggles] = useState<Record<string, boolean>>({});
  const [staff, setStaff] = useState<StaffNumber[]>([]);
  const [publicNumber, setPublicNumber] = useState('');
  const [testPhone, setTestPhone] = useState('');

  useEffect(() => {
    if (!data) return;
    setEnabled(data.enabled);
    setToggles(data.eventToggles ?? {});
    setStaff(data.staffNumbers ?? []);
    setPublicNumber(data.publicNumber ?? '');
  }, [data]);

  const save = api.notification.updateSettings.useMutation({
    onSuccess: () => {
      toast.success('Notification settings saved');
      void utils.notification.getSettings.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });
  const testSend = api.notification.testSend.useMutation({
    onSuccess: () => toast.success('Test WhatsApp message sent'),
    onError: (err) => toast.error(err.message),
  });

  if (isLoading) return <p className="text-zinc-500 text-sm py-6 text-center">Loading…</p>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-white">WhatsApp Notifications</h1>
        <p className="text-xs text-zinc-500 mt-0.5">
          Order confirmations, tracking updates and staff alerts via Meta WhatsApp Cloud API.
          Sent this month: {logData?.sentThisMonth ?? 0}
        </p>
      </div>

      {!data?.whatsappConfigured && (
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-4 text-sm text-amber-200">
          WhatsApp credentials are not configured on the server yet
          (WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID). Settings below are saved,
          but nothing will send until the tenant environment is configured and Meta
          templates are approved.
        </div>
      )}

      <div className="bg-zinc-900 border border-white/5 rounded-xl p-5 space-y-4">
        <label className="flex items-center gap-3 text-sm text-white">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4"
          />
          Enable WhatsApp notifications
        </label>

        <div className="grid gap-2">
          {data?.events.map(({ event, templateName }) => (
            <label key={event} className="flex items-center gap-3 text-sm text-zinc-300">
              <input
                type="checkbox"
                checked={toggles[event] !== false}
                onChange={(e) => setToggles({ ...toggles, [event]: e.target.checked })}
                className="h-4 w-4"
              />
              <span className="font-medium">{event}</span>
              <Badge variant="outline" className="text-xs border-white/10 text-zinc-500">
                template: {templateName}
              </Badge>
            </label>
          ))}
        </div>

        <div>
          <p className="text-sm font-medium text-white mb-2">Public wa.me number</p>
          <Input
            value={publicNumber}
            onChange={(e) => setPublicNumber(e.target.value)}
            placeholder="923XXXXXXXXX"
            className="max-w-xs"
          />
        </div>
      </div>

      <div className="bg-zinc-900 border border-white/5 rounded-xl p-5 space-y-3">
        <p className="text-sm font-medium text-white">Staff alert numbers (new-order alerts)</p>
        {staff.map((member, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <Input
              value={member.name}
              placeholder="Name"
              className="max-w-[160px]"
              onChange={(e) =>
                setStaff(staff.map((s, j) => (j === i ? { ...s, name: e.target.value } : s)))
              }
            />
            <Input
              value={member.phone}
              placeholder="03XX-XXXXXXX"
              className="max-w-[180px]"
              onChange={(e) =>
                setStaff(staff.map((s, j) => (j === i ? { ...s, phone: e.target.value } : s)))
              }
            />
            <label className="flex items-center gap-2 text-xs text-zinc-400">
              <input
                type="checkbox"
                checked={member.active}
                onChange={(e) =>
                  setStaff(staff.map((s, j) => (j === i ? { ...s, active: e.target.checked } : s)))
                }
              />
              Active
            </label>
            <Button variant="ghost" size="sm" onClick={() => setStaff(staff.filter((_, j) => j !== i))}>
              Remove
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          size="sm"
          onClick={() => setStaff([...staff, { name: '', phone: '', active: true }])}
        >
          Add staff number
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={() =>
            save.mutate({
              enabled,
              eventToggles: toggles,
              staffNumbers: staff.filter((s) => s.name && s.phone),
              publicNumber: publicNumber || null,
            })
          }
          disabled={save.isPending}
        >
          Save settings
        </Button>
        <Input
          value={testPhone}
          onChange={(e) => setTestPhone(e.target.value)}
          placeholder="Test number 03XX-XXXXXXX"
          className="max-w-[220px]"
        />
        <Button
          variant="outline"
          onClick={() => testSend.mutate({ phone: testPhone })}
          disabled={!testPhone || testSend.isPending}
        >
          Send test message
        </Button>
      </div>

      <div className="bg-zinc-900 border border-white/5 rounded-xl p-5">
        <p className="text-sm font-medium text-white mb-3">Recent notifications</p>
        <div className="space-y-2">
          {logData?.logs.length === 0 && (
            <p className="text-xs text-zinc-500">No notifications yet.</p>
          )}
          {logData?.logs.map((log: { id: string; status: string; event: string; recipient: string; error: string | null; createdAt: string | Date; order: { orderNumber: string } | null }) => (
            <div key={log.id} className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
              <Badge variant="outline" className="border-white/10 text-zinc-400">{log.status}</Badge>
              <span>{log.event}</span>
              <span>{log.order?.orderNumber ?? ''}</span>
              <span>{log.recipient}</span>
              {log.error && <span className="text-red-400">{log.error}</span>}
              <span className="text-zinc-600">
                {new Date(log.createdAt).toLocaleString('en-PK')}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
