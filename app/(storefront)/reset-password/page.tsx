'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, KeyRound, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { api } from '@/lib/trpc';

function ResetPasswordForm() {
  const router = useRouter();
  const token = useSearchParams().get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  const reset = api.user.resetPassword.useMutation({
    onSuccess: () => {
      toast.success('Password updated. Please sign in with your new password.');
      router.push('/login');
    },
    onError: (e) => toast.error(e.message || 'Could not reset password.'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) return toast.error('Password must be at least 8 characters.');
    if (password !== confirm) return toast.error('Passwords do not match.');
    reset.mutate({ token, newPassword: password });
  };

  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4 py-16 bg-background">
      <div className="max-w-md w-full p-6 sm:p-8 rounded-2xl bg-card border border-border shadow-xl">
        <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-600 flex items-center justify-center mx-auto mb-4">
          <KeyRound className="h-6 w-6" />
        </div>
        <h1 className="font-serif text-2xl font-bold text-center mb-2">Set New Password</h1>

        {!token ? (
          <div className="space-y-4 text-center">
            <p className="text-sm text-muted-foreground">
              This reset link is missing its token. Please request a new link.
            </p>
            <Button asChild className="w-full"><Link href="/forgot-password">Request Reset Link</Link></Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="password" className="text-xs font-medium">New Password</Label>
              <Input id="password" type="password" value={password} autoComplete="new-password"
                onChange={(e) => setPassword(e.target.value)} required minLength={8} className="text-sm" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm" className="text-xs font-medium">Confirm New Password</Label>
              <Input id="confirm" type="password" value={confirm} autoComplete="new-password"
                onChange={(e) => setConfirm(e.target.value)} required minLength={8} className="text-sm" />
            </div>
            <Button type="submit" disabled={reset.isPending} className="w-full bg-amber-500 hover:bg-amber-600 text-stone-950 font-bold">
              {reset.isPending ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Updating…</> : 'Update Password'}
            </Button>
            <div className="pt-2 text-center">
              <Link href="/login" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
                <ArrowLeft className="h-3.5 w-3.5" /><span>Back to Sign In</span>
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="min-h-[70vh] flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin" /></div>}>
      <ResetPasswordForm />
    </Suspense>
  );
}
