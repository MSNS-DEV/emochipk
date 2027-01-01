import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/server/db';
import { SafepayService } from '@/lib/payment/safepay';
import { decideWebhookTransition } from '@/lib/payment/webhook-policy';
import { sendMetaEvents, buildUserData, nowSeconds } from '@/lib/meta-capi';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

const SafepayWebhookSchema = z.object({
  data: z.object({
    token: z.string().optional(),
    tracker: z.string().optional(),
    state: z.string(), // 'PAID' | 'FAILED'
    order_id: z.string().optional(),
    // Amount/currency are verified against the order total when the
    // gateway sends them (see lib/payment/webhook-policy.ts).
    amount: z.number().optional(),
    currency: z.string().optional(),
    metadata: z.record(z.any()).optional(),
    payment_details: z.object({
      last4: z.string().optional(),
      scheme: z.string().optional(),
      amount: z.number().optional(),
      currency: z.string().optional(),
    }).optional(),
  }),
});

/**
 * POST /api/webhooks/safepay
 * Cryptographically verifies webhook payloads from Safepay and atomically updates order statuses.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const signature = req.headers.get('x-sfpy-signature') || req.headers.get('x-signature') || '';

    // 1. Verify cryptographic signature
    const isValid = SafepayService.verifyWebhookSignature(rawBody, signature);
    if (!isValid) {
      console.error('[Safepay Webhook] Invalid or missing HMAC signature');
      return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: 'Malformed JSON payload' }, { status: 400 });
    }

    const parsed = SafepayWebhookSchema.safeParse(rawJson);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid webhook schema', details: parsed.error.format() },
        { status: 400 }
      );
    }

    const event = parsed.data.data;
    const tracker = event.token || event.tracker;
    const orderNumber = (event.metadata?.order_id as string | undefined) || event.order_id;
    const state = event.state.toUpperCase();

    if (!orderNumber && !tracker) {
      return NextResponse.json({ error: 'Missing order identifier or tracker' }, { status: 400 });
    }

    // 2. Process order payment state atomically
    const result = await db.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: {
          OR: [
            ...(orderNumber ? [{ orderNumber }] : []),
            ...(tracker ? [{ awbNumber: tracker }, { paymentTransactions: { some: { transactionReference: tracker } } }] : []),
          ],
        },
        include: {
          items: { include: { variant: { include: { product: true } } } },
          shippingAddress: true,
          user: true,
        },
      });

      if (!order) {
        console.warn(`[Safepay Webhook] No matching order found for ${orderNumber || tracker}`);
        return { matched: false, alreadyProcessed: false, held: false, reason: 'no_matching_order', order: null };
      }

      // Idempotency / ordering / amount policy BEFORE any mutation:
      // duplicates and out-of-order events are no-ops, amount or
      // currency mismatches are held for review (never marked paid).
      const decision = decideWebhookTransition({
        state,
        orderStatus: order.status,
        paymentStatus: order.paymentStatus,
        orderPaymentMethod: order.paymentMethod,
        orderTotalPkr: Number(order.totalAmount),
        eventAmount: event.amount ?? event.payment_details?.amount,
        eventCurrency: event.currency ?? event.payment_details?.currency,
      });
      if (decision.action !== 'apply_paid' && decision.action !== 'apply_failed') {
        if (decision.action === 'hold') {
          console.error(
            `[Safepay Webhook] HELD for review: order=${order.orderNumber} state=${state} reason=${decision.reason}`
          );
        } else {
          console.warn(
            `[Safepay Webhook] No-op: order=${order.orderNumber} state=${state} reason=${decision.reason}`
          );
        }
        return {
          matched: true,
          alreadyProcessed: true,
          held: decision.action === 'hold',
          reason: decision.reason,
          order,
        };
      }
      if (!decision.amountVerified) {
        console.warn(
          `[Safepay Webhook] Applying ${state} for order=${order.orderNumber} without amount verification (gateway sent no amount)`
        );
      }

      // Update payment transaction if tracker exists
      if (tracker) {
        await tx.paymentTransaction.updateMany({
          where: { transactionReference: tracker },
          data: {
            status: state === 'PAID' ? 'CAPTURED' : 'FAILED',
            cardLast4: event.payment_details?.last4 || null,
            cardScheme: event.payment_details?.scheme || null,
            gatewayRawResponse: rawJson as any,
          },
        });
      }

      if (state === 'PAID') {
        const updated = await tx.order.update({
          where: { id: order.id },
          data: {
            paymentStatus: 'PAID_DIGITAL',
            status: 'PROCESSING',
          },
          include: {
            items: { include: { variant: { include: { product: true } } } },
            shippingAddress: true,
            user: true,
          },
        });
        return { matched: true, alreadyProcessed: false, held: false, reason: decision.reason, order: updated };
      } else if (state === 'FAILED') {
        const updated = await tx.order.update({
          where: { id: order.id },
          data: {
            status: 'CANCELLED',
            paymentStatus: 'UNPAID',
            notes: 'Safepay digital payment failed or was declined by issuing bank.',
          },
          include: {
            items: { include: { variant: { include: { product: true } } } },
            shippingAddress: true,
            user: true,
          },
        });

        // Restore inventory deducted during digital order creation
        for (const item of order.items) {
          await tx.inventory.update({
            where: { branchId_variantId: { branchId: order.branchId, variantId: item.variantId } },
            data: { quantity: { increment: item.quantity } },
          });

          await tx.inventoryTransaction.create({
            data: {
              variantId: item.variantId,
              branchId: order.branchId,
              quantity: item.quantity,
              type: "RETURN",
              referenceId: order.id,
              userId: order.userId,
            },
          });
        }

        return { matched: true, alreadyProcessed: false, held: false, reason: decision.reason, order: updated };
      }

      return { matched: true, alreadyProcessed: true, held: false, reason: decision.reason, order };
    });

    // 3. Fire Meta CAPI Purchase event for freshly captured payments
    if (!result.alreadyProcessed && result.order && state === 'PAID') {
      const order = result.order;
      const addr = order.shippingAddress;
      const [firstName, ...rest] = (addr?.fullName ?? '').split(' ');

      void sendMetaEvents([
        {
          event_name: 'Purchase',
          event_time: nowSeconds(),
          event_id: `purchase-${order.id}`,
          event_source_url: 'https://executivemochi.pk/checkout',
          action_source: 'website',
          user_data: buildUserData({
            email: order.user?.email,
            phone: addr?.phone,
            firstName,
            lastName: rest.join(' '),
            city: addr?.city,
            state: addr?.province,
            postalCode: addr?.postalCode ?? undefined,
            country: 'pk',
            userId: order.userId,
          }),
          custom_data: {
            order_id: order.orderNumber,
            currency: 'PKR',
            value: Number(order.totalAmount),
            num_items: order.items.length,
            content_type: 'product',
          },
        },
      ]);
    }

    return NextResponse.json({
      received: true,
      processed: !result.alreadyProcessed,
      held: result.held,
      reason: result.reason,
    });
  } catch (error) {
    console.error('[Safepay Webhook Error]:', error);
    return NextResponse.json(
      { error: 'Internal processing error' },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    service: 'Executive Mochi - Safepay Webhook',
    status: 'active',
    timestamp: new Date().toISOString(),
  });
}
