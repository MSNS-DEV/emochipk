'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, KeyRound, MessageCircle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { api } from '@/lib/trpc';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const requestReset = api.user.requestPasswordReset.useMutation({
    onSuccess: () => setSubmitted(true),
    onError: () => toast.error('Could not process your request. Please try again.'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      toast.error('Please enter your email address');
      return;
    }
    requestReset.mutate({ email: email.trim() });
  };

  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4 py-16 bg-background">
      <div className="max-w-md w-full p-6 sm:p-8 rounded-2xl bg-card border border-border shadow-xl">
        <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-600 flex items-center justify-center mx-auto mb-4">
          <KeyRound className="h-6 w-6" />
        </div>
        <h1 className="font-serif text-2xl font-bold text-center mb-2">Reset Password</h1>
        <p className="text-xs sm:text-sm text-muted-foreground text-center mb-6">
          Enter your registered email address and we&apos;ll send you a single-use reset link, valid for 1 hour.
        </p>

        {submitted ? (
          <div className="space-y-4 text-center">
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs sm:text-sm text-amber-800 dark:text-amber-300">
              If an account is associated with <strong>{email}</strong>, a password reset link is on its way.
              Check your inbox (and spam folder). The link expires in 1 hour.
            </div>
            <a
              href="https://wa.me/923006314988?text=Hello%20Executive%20Mochi,%20I%20need%20help%20resetting%20my%20account%20password"
              target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 w-full px-4 py-2.5 rounded-lg border border-border text-xs sm:text-sm font-semibold hover:bg-muted transition-colors"
            >
              <MessageCircle className="h-4 w-4" />
              <span>Still stuck? WhatsApp support</span>
            </a>
            <div className="pt-2">
              <Link href="/login" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
                <ArrowLeft className="h-3.5 w-3.5" /><span>Back to Sign In</span>
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="email" className="text-xs font-medium">Email Address</Label>
              <Input
                id="email" type="email" placeholder="name@example.com"
                value={email} onChange={(e) => setEmail(e.target.value)} required className="text-sm"
                autoComplete="email"
              />
            </div>
            <Button type="submit" disabled={requestReset.isPending} className="w-full bg-amber-500 hover:bg-amber-600 text-stone-950 font-bold">
              {requestReset.isPending ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Sending…</> : 'Send Reset Link'}
            </Button>
            <div className="pt-4 border-t border-border text-xs text-muted-foreground">
              <Link href="/login" className="hover:text-foreground inline-flex items-center gap-1">
                <ArrowLeft className="h-3 w-3" /><span>Back to Sign In</span>
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
