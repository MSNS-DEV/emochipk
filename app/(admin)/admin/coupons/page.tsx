'use client';

import { useState } from 'react';
import { api } from '@/lib/trpc';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { Loader2, TicketPercent } from 'lucide-react';

export default function AdminCouponsPage() {
  const utils = api.useUtils();
  const { data: coupons = [], isLoading } = api.coupon.list.useQuery();
  const [form, setForm] = useState({
    code: '', description: '', discountType: 'PERCENTAGE' as 'PERCENTAGE' | 'FIXED_AMOUNT',
    discountValue: '', maxDiscountCap: '', minSubtotal: '', usageLimit: '', perUserLimit: '', endsAt: '',
  });

  const invalidate = () => utils.coupon.list.invalidate();
  const create = api.coupon.create.useMutation({
    onSuccess: () => { invalidate(); toast.success('Coupon created'); setForm({ ...form, code: '', description: '', discountValue: '' }); },
    onError: (e) => toast.error(e.message || 'Could not create coupon'),
  });
  const setActive = api.coupon.setActive.useMutation({
    onSuccess: () => { invalidate(); toast.success('Coupon updated'); },
    onError: (e) => toast.error(e.message || 'Could not update coupon'),
  });

  const num = (v: string) => (v.trim() ? Number(v) : undefined);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    create.mutate({
      code: form.code.trim(),
      description: form.description.trim() || undefined,
      discountType: form.discountType,
      discountValue: Number(form.discountValue),
      maxDiscountCap: num(form.maxDiscountCap),
      minSubtotal: num(form.minSubtotal),
      usageLimit: num(form.usageLimit),
      perUserLimit: num(form.perUserLimit),
      endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : undefined,
      isActive: true,
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <TicketPercent className="h-6 w-6" /> Coupons
        </h1>
        <p className="text-sm text-muted-foreground">
          Database-backed promo codes. Discounts are always recomputed server-side at checkout.
        </p>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-lg">Create Coupon</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={handleCreate} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="grid gap-2">
              <Label htmlFor="code">Code *</Label>
              <Input id="code" value={form.code} required placeholder="EID25"
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} />
            </div>
            <div className="grid gap-2">
              <Label>Type *</Label>
              <Select value={form.discountType}
                onValueChange={(v) => setForm({ ...form, discountType: v as typeof form.discountType })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="PERCENTAGE">Percentage (%)</SelectItem>
                  <SelectItem value="FIXED_AMOUNT">Fixed amount (PKR)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="value">Value *</Label>
              <Input id="value" type="number" min="1" required value={form.discountValue}
                onChange={(e) => setForm({ ...form, discountValue: e.target.value })} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="cap">Max discount cap (PKR)</Label>
              <Input id="cap" type="number" min="1" value={form.maxDiscountCap}
                onChange={(e) => setForm({ ...form, maxDiscountCap: e.target.value })} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="min">Min subtotal (PKR)</Label>
              <Input id="min" type="number" min="0" value={form.minSubtotal}
                onChange={(e) => setForm({ ...form, minSubtotal: e.target.value })} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="usage">Total usage limit</Label>
              <Input id="usage" type="number" min="1" value={form.usageLimit}
                onChange={(e) => setForm({ ...form, usageLimit: e.target.value })} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="perUser">Per-customer limit</Label>
              <Input id="perUser" type="number" min="1" value={form.perUserLimit}
                onChange={(e) => setForm({ ...form, perUserLimit: e.target.value })} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ends">Ends at</Label>
              <Input id="ends" type="datetime-local" value={form.endsAt}
                onChange={(e) => setForm({ ...form, endsAt: e.target.value })} />
            </div>
            <div className="grid gap-2 sm:col-span-2 lg:col-span-3">
              <Label htmlFor="desc">Description</Label>
              <Input id="desc" value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div className="flex items-end">
              <Button type="submit" disabled={create.isPending} className="w-full">
                {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Create Coupon'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-lg">All Coupons</CardTitle></CardHeader>
        <CardContent>
          {isLoading ? (
            <Loader2 className="h-6 w-6 animate-spin" />
          ) : coupons.length === 0 ? (
            <p className="text-sm text-muted-foreground">No coupons yet.</p>
          ) : (
            <div className="space-y-3">
              {coupons.map((c) => (
                <div key={c.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
                  <span className="font-mono font-semibold">{c.code}</span>
                  <Badge variant={c.isActive ? 'default' : 'secondary'}>{c.isActive ? 'Active' : 'Inactive'}</Badge>
                  <span className="text-sm text-muted-foreground">
                    {c.discountType === 'PERCENTAGE' ? `${Number(c.discountValue)}% off` : `PKR ${Number(c.discountValue).toLocaleString()} off`}
                    {c.maxDiscountCap ? ` · cap PKR ${Number(c.maxDiscountCap).toLocaleString()}` : ''}
                    {c.minSubtotal ? ` · min PKR ${Number(c.minSubtotal).toLocaleString()}` : ''}
                    {` · used ${c.usedCount}${c.usageLimit ? `/${c.usageLimit}` : ''}`}
                    {c.endsAt ? ` · ends ${new Date(c.endsAt).toLocaleDateString('en-PK')}` : ''}
                  </span>
                  <Button
                    variant="outline" size="sm" className="ml-auto"
                    disabled={setActive.isPending}
                    onClick={() => setActive.mutate({ id: c.id, isActive: !c.isActive })}
                  >
                    {c.isActive ? 'Deactivate' : 'Activate'}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
