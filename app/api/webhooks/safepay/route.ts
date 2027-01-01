import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/server/db';
import { SafepayService } from '@/lib/payment/safepay';
import { decideWebhookTransition } from '@/lib/payment/webhook-policy';
import { sendMetaEvents, buildUserData, nowSeconds } from '@/lib/meta-capi';
import { z } from 'zod';
import { gatewayAmountMatches } from '@/lib/payment/methods';
import { enqueueCustomerNotification } from '@/lib/whatsapp/notify';

export const dynamic = 'force-dynamic';

const SafepayWebhookSchema = z.object({
  data: z.object({
    token: z.string().optional(),
    tracker: z.string().optional(),
    state: z.string(), // 'PAID' | 'FAILED'
    order_id: z.string().optional(),
    // Amount/currency are verified against the order total when the
    // gateway sends them (see lib/payment/webhook-policy.ts). Safepay
    // may send the amount as a string; it is coerced before checking.
    amount: z.union([z.number(), z.string()]).optional(),
    currency: z.string().optional(),
    metadata: z.record(z.any()).optional(),
    payment_details: z.object({
      last4: z.string().optional(),
      scheme: z.string().optional(),
      amount: z.union([z.number(), z.string()]).optional(),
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
        return { matched: false, alreadyProcessed: false, held: false, reason: 'no_matching_order', amountMismatch: false, order: null };
      }

      // Idempotency / ordering / amount policy BEFORE any mutation:
      // duplicates and out-of-order events are no-ops, amount or
      // currency mismatches are held for review (never marked paid).
      const rawEventAmount = event.amount ?? event.payment_details?.amount;
      const eventAmount =
        rawEventAmount === undefined ? undefined : Number(rawEventAmount);
      const eventCurrency = event.currency ?? event.payment_details?.currency;
      const decision = decideWebhookTransition({
        state,
        orderStatus: order.status,
        paymentStatus: order.paymentStatus,
        orderPaymentMethod: order.paymentMethod,
        orderTotalPkr: Number(order.totalAmount),
        eventAmount,
        eventCurrency,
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
          amountMismatch:
            decision.reason === 'amount_mismatch' ||
            decision.reason === 'currency_mismatch',
          order,
        };
      }
      if (!decision.amountVerified) {
        console.warn(
          `[Safepay Webhook] Applying ${state} for order=${order.orderNumber} without amount verification (gateway sent no amount)`
        );
      }

      // Phase 1 amount/currency verification, before any mutation: a
      // signed webhook for the wrong amount must never mark this order
      // paid. This is a second check alongside the transition policy
      // above (paisa/PKR normalization, 1 PKR tolerance).
      if (
        state === 'PAID' &&
        ((eventCurrency && eventCurrency.toUpperCase() !== 'PKR') ||
          !gatewayAmountMatches(rawEventAmount, Number(order.totalAmount)))
      ) {
        console.error(
          `[Safepay Webhook] Amount/currency mismatch for ${order.orderNumber}`
        );
        return {
          matched: true,
          alreadyProcessed: true,
          held: true,
          reason: 'amount_mismatch',
          amountMismatch: true,
          order,
        };
      }

      // Phase 1 idempotency: an order already PROCESSING must not be
      // re-applied — in particular a FAILED event must not cancel it or
      // restore inventory. (Duplicate PAID / duplicate FAILED on a
      // cancelled order are already no-ops via the policy above.)
      if (order.status === 'PROCESSING') {
        return {
          matched: true,
          alreadyProcessed: true,
          held: false,
          reason: 'already_processing',
          amountMismatch: false,
          order,
        };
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
        return { matched: true, alreadyProcessed: false, held: false, reason: decision.reason, amountMismatch: false, order: updated };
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

        return { matched: true, alreadyProcessed: false, held: false, reason: decision.reason, amountMismatch: false, order: updated };
      }

      return { matched: true, alreadyProcessed: true, held: false, reason: decision.reason, amountMismatch: false, order };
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

    // Phase 1 WhatsApp payment confirmation (enqueue only, non-blocking).
    if (!result.alreadyProcessed && result.order && state === 'PAID') {
      try {
        await enqueueCustomerNotification(db, 'payment_confirmed', {
          orderId: result.order.id,
          customerPhone: result.order.shippingAddress?.phone,
          whatsappOptIn: result.order.whatsappOptIn,
          ctx: {
            orderNumber: result.order.orderNumber,
            customerName: result.order.shippingAddress?.fullName,
            totalAmountPKR: Number(result.order.totalAmount),
            paymentMethod: result.order.paymentMethod,
            city: result.order.shippingAddress?.city,
          },
        });
      } catch (err) {
        console.error('[WhatsApp] Failed to enqueue payment confirmation:', err);
      }
    }

    return NextResponse.json({
      received: true,
      processed: !result.alreadyProcessed,
      held: result.held,
      reason: result.reason,
      ...(result.amountMismatch ? { amountMismatch: true } : {}),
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
