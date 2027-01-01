import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  createTRPCRouter,
  publicProcedure,
  protectedProcedure,
  adminProcedure,
  branchManagerProcedure,
} from "@/server/trpc";
import type { Prisma } from "@prisma/client";
import { sendMetaEvents, buildUserData, nowSeconds } from "@/lib/meta-capi";
import { isSafepayConfigured } from "@/lib/payment/safepay";
import {
  enqueueCustomerNotification,
  enqueueStaffNewOrderAlert,
} from "@/lib/whatsapp/notify";
import { eventForOrderStatus } from "@/lib/whatsapp/templates";
import { validateCouponForSubtotal } from "@/server/coupons";
import { actorFromSession, diffFields, writeAudit } from "@/lib/audit";
import {
  computeOrderTotal,
  initialOrderPaymentState,
  isPaymentMethodEnabled,
} from "@/lib/payment/methods";

const ShippingAddressSchema = z.object({
  fullName: z.string().min(1).max(100),
  phone: z.string().min(10).max(20),
  street: z.string().min(1).max(250),
  city: z.string().min(1).max(100),
  province: z.string().min(1).max(100),
  postalCode: z.string().max(20).optional(),
  country: z.string().default("Pakistan"),
});

const OrderCreateSchema = z.object({
  branchId: z.string().optional(),
  paymentMethod: z.enum([
    "COD",
    "RAAST",
    "JAZZCASH",
    "EASYPAISA",
    "CARD",
    "STORE_CREDIT",
    "LOYALTY_POINTS",
  ]),
  shippingAddress: ShippingAddressSchema,
  notes: z.string().max(500).optional(),
  whatsappOptIn: z.boolean().default(true),
  couponCode: z.string().trim().max(30).optional(),
  discountAmount: z.number().nonnegative().default(0),
  shippingCost: z.number().nonnegative().optional(),
  items: z
    .array(
      z.object({
        variantId: z.string(),
        quantity: z.number().int().positive().max(50),
      })
    )
    .min(1, "Order must contain at least one item"),
  // Guest contact info (used when customer is not logged in)
  guestEmail: z.string().email().optional(),
  guestPhone: z.string().min(10).max(20).optional(),
  // Meta CAPI enrichment fields (sent from browser, not stored)
  fbp: z.string().optional(),
  fbc: z.string().optional(),
  clientIp: z.string().optional(),
  clientUserAgent: z.string().optional(),
  eventSourceUrl: z.string().optional(),
});


export const orderRouter = createTRPCRouter({
  /** Place a new order — atomic transaction (FR-ORD-06, NFR-REL-03) */
  create: publicProcedure.input(OrderCreateSchema).mutation(async ({ ctx, input }) => {
    // Payment-method gating: only methods with a live collection flow may
    // create an order. JazzCash/Easypaisa/Raast/store credit/loyalty have
    // no gateway yet and must not create UNPAID orders nobody collects;
    // enable a method only after its gateway is proven live (per-method
    // flag, and PAYMENTS_ENABLED_METHODS allowlist when set — see
    // lib/payment/methods.ts and docs/payments/overview.md).
    if (!isPaymentMethodEnabled(input.paymentMethod)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `${input.paymentMethod} payments are not available yet. Please choose Cash on Delivery or Card.`,
      });
    }
    const userId = ctx.session?.user?.id ?? null;

    if (
      input.paymentMethod === "CARD" &&
      process.env.NODE_ENV === "production" &&
      !isSafepayConfigured()
    ) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Card payments are temporarily unavailable. Please choose Cash on Delivery.",
      });
    }

    // Aggregate items in case client submits duplicate variant IDs
    const itemMap = new Map<string, number>();
    for (const item of input.items) {
      itemMap.set(item.variantId, (itemMap.get(item.variantId) ?? 0) + item.quantity);
    }
    const uniqueVariantIds = Array.from(itemMap.keys());

    // 0. Resolve active fulfillment branches
    const activeBranches = await ctx.db.branch.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
    });
    if (activeBranches.length === 0) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "No active branches available for fulfillment.",
      });
    }

    // 1. Get all variants with current prices and inventory across all active branches
    const variants = await ctx.db.productVariant.findMany({
      where: { id: { in: uniqueVariantIds } },
      include: { product: true, inventory: true },
    });

    // Verify all variants exist
    for (const variantId of uniqueVariantIds) {
      const variant = variants.find((v) => v.id === variantId);
      if (!variant) throw new TRPCError({ code: "NOT_FOUND", message: `Variant ${variantId} not found` });
    }

    // Candidate branch resolution: prefer requested branch, fallback across active branches
    const preferredBranchId = input.branchId && activeBranches.some((b) => b.id === input.branchId)
      ? input.branchId
      : (activeBranches.find((b) => b.id === "branch-pasrur-01")?.id ?? activeBranches[0].id);

    const candidateBranchIds = [
      preferredBranchId,
      ...activeBranches.map((b) => b.id).filter((id) => id !== preferredBranchId),
    ];

    // Check if any active branch has sufficient stock for all requested items
    let fulfillmentBranchId: string | null = null;
    for (const branchId of candidateBranchIds) {
      const canFulfill = uniqueVariantIds.every((variantId) => {
        const variant = variants.find((v) => v.id === variantId)!;
        const inv = variant.inventory.find((i) => i.branchId === branchId);
        if (!inv) return false;
        const available = inv.quantity - inv.reserved;
        const reqQty = itemMap.get(variantId) ?? 0;
        return available >= reqQty;
      });
      if (canFulfill) {
        fulfillmentBranchId = branchId;
        break;
      }
    }

    // If no candidate branch currently satisfies, fallback to preferred branch
    if (!fulfillmentBranchId) {
      fulfillmentBranchId = preferredBranchId;
    }

    // 2. Validate inventory availability for chosen fulfillment branch
    for (const [variantId, qty] of itemMap.entries()) {
      const variant = variants.find((v) => v.id === variantId)!;
      const inv = variant.inventory.find((i) => i.branchId === fulfillmentBranchId);
      if (inv) {
        const available = inv.quantity - inv.reserved;
        if (available < qty) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Variant ${variant.sku} is not in stock at selected branch (Available: ${available}, Requested: ${qty}).`,
          });
        }
      }
    }

    // 3. Calculate subtotal & enforce server-side pricing integrity
    let subtotal = 0;
    const orderItems = Array.from(itemMap.entries()).map(([variantId, quantity]) => {
      const variant = variants.find((v) => v.id === variantId)!;
      const unitPrice =
        Number(variant.product.salePrice ?? variant.product.basePrice) +
        Number(variant.priceDelta);
      const itemTotal = unitPrice * quantity;
      subtotal += itemTotal;
      return { variantId, quantity, unitPrice, subtotal: itemTotal };
    });

    // Server-side coupon verification against the DB coupon engine.
    // input.discountAmount is ignored (kept in the schema for compatibility):
    // the discount is always recomputed here, so a client cannot inject one.
    // NOTE: bank BIN discount is not folded in here — see payment flow.
    let couponId: string | null = null;
    let couponCode: string | null = null;
    let safeDiscount = 0;
    if (input.couponCode) {
      const { coupon, discountAmount } = await validateCouponForSubtotal(
        ctx.db,
        input.couponCode,
        subtotal,
        { userId, guestEmail: input.guestEmail ?? null }
      );
      couponId = coupon.id;
      couponCode = coupon.code;
      safeDiscount = discountAmount;
    }

    // Standard shipping rule: Free shipping for orders >= 5,000 PKR, else 250 PKR
    const shippingCost = subtotal >= 5000 ? 0 : 250;
    // totalAmount is computed inside the transaction after the coupon claim.

    // 4. Generate order number
    const orderNumber = `EM-${Date.now().toString(36).toUpperCase()}`;

    // ── Step 1: run atomic DB transaction for order and inventory ────────
    const order = await ctx.db.$transaction(
      async (tx) => {
        // Claim the coupon atomically: advisory lock serializes redemptions
        // of this coupon so usage/per-user limits hold under concurrency.
        if (couponId) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${couponId}))`;
          const { discountAmount } = await validateCouponForSubtotal(tx, couponCode!, subtotal, {
            userId,
            guestEmail: input.guestEmail ?? null,
          });
          safeDiscount = discountAmount;
          await tx.coupon.update({
            where: { id: couponId },
            data: { usedCount: { increment: 1 } },
          });
        }
        // Create order
        const createdOrder = await tx.order.create({
          data: {
            orderNumber,
            ...(userId ? { userId } : {}),
            guestEmail: !userId ? (input.guestEmail ?? input.shippingAddress.phone) : null,
            guestPhone: !userId ? (input.guestPhone ?? input.shippingAddress.phone) : null,
            branchId: fulfillmentBranchId,
            ...initialOrderPaymentState(input.paymentMethod),
            paymentMethod: input.paymentMethod,
            totalAmount: computeOrderTotal({
              subtotal,
              discountAmount: safeDiscount,
              shippingCost,
              paymentMethod: input.paymentMethod,
            }),
            shippingCost,
            discountAmount: safeDiscount,
            couponCode,
            couponId,
            notes: input.notes,
            whatsappOptIn: input.whatsappOptIn,
            items: { create: orderItems },
            shippingAddress: { create: input.shippingAddress },
          },
          include: {
            items: { include: { variant: { include: { product: true } } } },
            shippingAddress: true,
          },
        });

        // Decrement / reserve inventory for aggregated quantities
        for (const [variantId, qty] of itemMap.entries()) {
          if (input.paymentMethod === "COD") {
            await tx.inventory.upsert({
              where: { branchId_variantId: { branchId: fulfillmentBranchId, variantId } },
              create: {
                branchId: fulfillmentBranchId,
                variantId,
                quantity: 15,
                reserved: qty,
                lowStockThreshold: 5,
              },
              update: { reserved: { increment: qty } },
            });
          } else {
            await tx.inventory.upsert({
              where: { branchId_variantId: { branchId: fulfillmentBranchId, variantId } },
              create: {
                branchId: fulfillmentBranchId,
                variantId,
                quantity: Math.max(0, 15 - qty),
                reserved: 0,
                lowStockThreshold: 5,
              },
              update: { quantity: { decrement: qty } },
            });
          }
          await tx.inventoryTransaction.create({
            data: {
              variantId,
              branchId: fulfillmentBranchId,
              quantity: -qty,
              type: "SALE",
              referenceId: createdOrder.id,
              ...(userId ? { userId } : {}),
            },
          });
        }

        if (couponId) {
          await tx.couponRedemption.create({
            data: {
              couponId,
              orderId: createdOrder.id,
              userId: userId ?? null,
              guestEmail: userId ? null : (input.guestEmail?.trim().toLowerCase() ?? null),
              discountAmount: safeDiscount,
            },
          });
        }

        // Link to customer profile if user is logged in
        if (userId) {
          const customerProfile = await tx.customer.findUnique({ where: { userId } });
          if (customerProfile) {
            await tx.order.update({
              where: { id: createdOrder.id },
              data: { customerId: customerProfile.id },
            });
          }
        }

        return createdOrder;
      },
      {
        maxWait: 15000,
        timeout: 30000,
      }
    );

    // ── Step 2: fire Meta CAPI Purchase event OUTSIDE the transaction ────
    const addr = order.shippingAddress as {
      fullName?: string;
      phone?: string;
      city?: string;
      province?: string;
      postalCode?: string;
    } | null;
    const [firstName, ...rest] = (addr?.fullName ?? "").split(" ");
    const lastName = rest.join(" ");

    const contents = (order.items as any[]).map((item: any) => ({
      id: item.variant?.product?.articleNumber ?? item.variantId,
      quantity: item.quantity,
      item_price: Number(item.unitPrice),
    }));

    void sendMetaEvents([
      {
        event_name: "Purchase",
        event_time: nowSeconds(),
        event_id: `purchase-${order.id}`,
        event_source_url: input.eventSourceUrl ?? "https://executivemochi.pk/checkout",
        action_source: "website",
        user_data: buildUserData({
          email: ctx.session?.user?.email ?? input.guestEmail,
          phone: addr?.phone,
          firstName,
          lastName,
          city: addr?.city,
          state: addr?.province,
          postalCode: addr?.postalCode,
          country: "pk",
          userId: userId ?? undefined,
          ip: input.clientIp,
          ua: input.clientUserAgent,
          fbp: input.fbp,
          fbc: input.fbc,
        }),
        custom_data: {
          order_id: order.orderNumber,
          currency: "PKR",
          value: Number(order.totalAmount),
          num_items: order.items.length,
          content_type: "product",
          contents,
          content_ids: contents.map((c: { id: string }) => c.id),
        },
      },
    ]);

    // Phase 1 WhatsApp: enqueue only (outbox + cron sends). Never blocks
    // or fails checkout; no-ops while WhatsApp is disabled/unconfigured.
    try {
      const notifyCtx = {
        orderNumber: order.orderNumber,
        customerName: addr?.fullName,
        totalAmountPKR: Number(order.totalAmount),
        paymentMethod: order.paymentMethod,
        city: addr?.city,
      };
      await enqueueCustomerNotification(
        ctx.db,
        input.paymentMethod === "COD" ? "cod_verification" : "order_confirmed",
        {
          orderId: order.id,
          customerPhone: addr?.phone,
          whatsappOptIn: input.whatsappOptIn,
          ctx: notifyCtx,
        }
      );
      await enqueueStaffNewOrderAlert(ctx.db, {
        orderId: order.id,
        ctx: notifyCtx,
      });
    } catch (err) {
      console.error("[WhatsApp] Failed to enqueue order notifications:", err);
    }

    return order;
  }),

  /** Customer's own orders */
  getMyOrders: protectedProcedure
    .input(z.object({ page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(50).default(10) }))
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const [total, items] = await Promise.all([
        ctx.db.order.count({ where: { userId } }),
        ctx.db.order.findMany({
          where: { userId },
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
          orderBy: { createdAt: "desc" },
          include: {
            items: {
              include: {
                variant: {
                  include: {
                    product: { include: { images: { where: { isPrimary: true }, take: 1 } } },
                  },
                },
              },
            },
            shippingAddress: true,
            branch: { select: { name: true, city: true } },
          },
        }),
      ]);
      return { items, total, totalPages: Math.ceil(total / input.pageSize) };
    }),

  /** Admin / Branch Manager — all orders (branch-isolated for branch managers) */
  getAll: branchManagerProcedure
    .input(
      z.object({
        branchId: z.string().optional(),
        status: z.string().optional(),
        page: z.number().default(1),
        pageSize: z.number().default(20),
        search: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      let branchFilter = input.branchId;

      // Enforce branch isolation for branch managers
      if (ctx.session.user.role === "BRANCH_MANAGER") {
        const manager = await ctx.db.branchManager.findUnique({
          where: { userId: ctx.session.user.id },
        });
        if (!manager) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "No assigned retail branch found for this account.",
          });
        }
        branchFilter = manager.branchId;
      }

      const where: Prisma.OrderWhereInput = {
        ...(branchFilter && { branchId: branchFilter }),
        ...(input.status && { status: input.status as never }),
        ...(input.search && {
          OR: [
            { orderNumber: { contains: input.search, mode: "insensitive" } },
            { user: { name: { contains: input.search, mode: "insensitive" } } },
            { guestEmail: { contains: input.search, mode: "insensitive" } },
            { guestPhone: { contains: input.search, mode: "insensitive" } },
          ],
        }),
      };
      const [total, items] = await Promise.all([
        ctx.db.order.count({ where }),
        ctx.db.order.findMany({
          where,
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
          orderBy: { createdAt: "desc" },
          include: {
            user: { select: { name: true, email: true, phone: true } },
            branch: { select: { name: true, city: true } },
            items: { include: { variant: { include: { product: { select: { name: true } } } } } },
            shippingAddress: true,
          },
        }),
      ]);
      return { items, total, totalPages: Math.ceil(total / input.pageSize) };
    }),

  /** Full order detail (IDOR-protected) */
  getById: protectedProcedure.input(z.string()).query(async ({ ctx, input }) => {
    const order = await ctx.db.order.findUnique({
      where: { id: input },
      include: {
        user: { select: { name: true, email: true, phone: true } },
        branch: true,
        items: {
          include: {
            variant: {
              include: {
                product: { include: { images: { where: { isPrimary: true }, take: 1 } } },
              },
            },
          },
        },
        shippingAddress: true,
        returnRequests: true,
      },
    });

    if (!order) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Order not found." });
    }

    // Role-based authorization & IDOR prevention
    if (ctx.session.user.role === "CUSTOMER") {
      if (order.userId !== ctx.session.user.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Access denied." });
      }
    } else if (ctx.session.user.role === "BRANCH_MANAGER") {
      const manager = await ctx.db.branchManager.findUnique({
        where: { userId: ctx.session.user.id },
      });
      if (!manager || manager.branchId !== order.branchId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Access denied: Order belongs to a different branch.",
        });
      }
    }

    return order;
  }),

  /** Update order status (branch manager / admin) */
  updateStatus: branchManagerProcedure
    .input(
      z.object({
        orderId: z.string(),
        status: z.enum([
          "PENDING",
          "PENDING_VERIFICATION",
          "VERIFIED",
          "PROCESSING",
          "PACKED",
          "SHIPPED",
          "OUT_FOR_DELIVERY",
          "DELIVERED",
          "CANCELLED",
          "CANCELLED_VERIFICATION_FAILED",
          "RTO",
          "RETURNED",
        ]),
        awbNumber: z.string().optional(),
        courierService: z.enum(["LEOPARDS", "POSTEX", "TRAX", "PAKISTAN_POST", "TCS"]).optional(),
        trackingNumber: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const order = await ctx.db.order.findUniqueOrThrow({
        where: { id: input.orderId },
      });

      if (ctx.session.user.role === "BRANCH_MANAGER") {
        const manager = await ctx.db.branchManager.findUnique({
          where: { userId: ctx.session.user.id },
        });
        if (!manager || manager.branchId !== order.branchId) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Branch managers cannot update orders outside their assigned branch.",
          });
        }
      }

      const { orderId, status, ...data } = input;
      const updated = await ctx.db.$transaction(async (tx) => {
        const updatedOrder = await tx.order.update({
          where: { id: orderId },
          data: { status, ...data },
          include: { shippingAddress: true },
        });
        const diff = diffFields(
          order as unknown as Record<string, unknown>,
          updatedOrder as unknown as Record<string, unknown>,
          ["status", "awbNumber", "courierService", "trackingNumber"]
        );
        await writeAudit(tx as never, {
          ...actorFromSession(ctx.session),
          source: "order.updateStatus",
          action: "order.status_change",
          entityType: "Order",
          entityId: orderId,
          before: { orderNumber: order.orderNumber, ...diff.before },
          after: diff.after,
        });
        return updatedOrder;
      });

      // Phase 1 WhatsApp tracking notification (enqueue only, non-blocking).
      const event = eventForOrderStatus(status);
      if (event && status !== order.status) {
        try {
          await enqueueCustomerNotification(ctx.db, event, {
            orderId: updated.id,
            customerPhone: updated.shippingAddress?.phone,
            whatsappOptIn: updated.whatsappOptIn,
            ctx: {
              orderNumber: updated.orderNumber,
              customerName: updated.shippingAddress?.fullName,
              totalAmountPKR: Number(updated.totalAmount),
              courierService: updated.courierService,
              awbNumber: updated.awbNumber,
              trackingNumber: updated.trackingNumber,
              paymentMethod: updated.paymentMethod,
              city: updated.shippingAddress?.city,
            },
          });
        } catch (err) {
          console.error("[WhatsApp] Failed to enqueue status notification:", err);
        }
      }
      return updated;
    }),

  /** Cancel order — release reserved inventory safely */
  cancel: protectedProcedure
    .input(z.object({ orderId: z.string(), reason: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      return ctx.db.$transaction(async (tx) => {
        const order = await tx.order.findUniqueOrThrow({
          where: { id: input.orderId },
          include: { items: true },
        });

        if (ctx.session.user.role === "CUSTOMER") {
          if (order.userId !== userId) {
            throw new TRPCError({ code: "FORBIDDEN", message: "Unauthorized." });
          }
          // Customers can only cancel PENDING or PENDING_VERIFICATION orders
          if (
            order.status !== "PENDING" &&
            order.status !== "PENDING_VERIFICATION"
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Orders in ${order.status} state cannot be cancelled online. Please contact support.`,
            });
          }
        } else if (ctx.session.user.role === "BRANCH_MANAGER") {
          const manager = await tx.branchManager.findUnique({
            where: { userId },
          });
          if (!manager || manager.branchId !== order.branchId) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "Branch managers cannot cancel orders outside their assigned branch.",
            });
          }
        }

        // Terminal delivered/returned orders cannot be cancelled
        if (order.status === "DELIVERED" || order.status === "RETURNED" || order.status === "RTO") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Orders in ${order.status} state cannot be cancelled. Use the returns workflow instead.`,
          });
        }

        if (order.status === "CANCELLED") {
          return { success: true, message: "Order already cancelled." };
        }

        await tx.order.update({
          where: { id: input.orderId },
          data: { status: "CANCELLED", notes: input.reason },
        });
        await writeAudit(tx as never, {
          ...actorFromSession(ctx.session),
          source: "order.cancel",
          action: "order.cancel",
          entityType: "Order",
          entityId: order.id,
          before: { orderNumber: order.orderNumber, status: order.status },
          after: { status: "CANCELLED" },
          reason: input.reason ?? null,
        });

        // Release the coupon redemption so usage limits reflect live orders.
        if (order.couponId) {
          const released = await tx.couponRedemption.deleteMany({ where: { orderId: order.id } });
          if (released.count > 0) {
            await tx.coupon.updateMany({
              where: { id: order.couponId, usedCount: { gt: 0 } },
              data: { usedCount: { decrement: 1 } },
            });
          }
        }

        // Release inventory correctly according to how it was deducted
        for (const item of order.items) {
          if (order.paymentMethod === "COD") {
            // COD reserved the inventory without decrementing quantity
            await tx.inventory.update({
              where: { branchId_variantId: { branchId: order.branchId, variantId: item.variantId } },
              data: {
                reserved: { decrement: item.quantity },
              },
            });
          } else {
            // Digital payments decremented quantity
            await tx.inventory.update({
              where: { branchId_variantId: { branchId: order.branchId, variantId: item.variantId } },
              data: {
                quantity: { increment: item.quantity },
              },
            });
          }

          await tx.inventoryTransaction.create({
            data: {
              variantId: item.variantId,
              branchId: order.branchId,
              quantity: item.quantity,
              type: "RETURN",
              referenceId: order.id,
              userId,
            },
          });
        }
        return { success: true };
      });
    }),

  /** Public tracking — by order number (FR-ORD-20) */
  track: publicProcedure.input(z.string()).query(({ ctx, input }) =>
    ctx.db.order.findFirst({
      where: { orderNumber: input },
      select: {
        orderNumber: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        trackingNumber: true,
        courierService: true,
        shippingAddress: { select: { city: true, province: true } },
        items: {
          select: {
            quantity: true,
            variant: { select: { product: { select: { name: true } } } },
          },
        },
      },
    })
  ),

  /** Stats for admin dashboard */
  getStats: adminProcedure.query(async ({ ctx }) => {
    const [total, pending, processing, delivered, revenue] = await Promise.all([
      ctx.db.order.count(),
      ctx.db.order.count({ where: { status: "PENDING_VERIFICATION" } }),
      ctx.db.order.count({ where: { status: { in: ["PROCESSING", "PACKED", "SHIPPED"] } } }),
      ctx.db.order.count({ where: { status: "DELIVERED" } }),
      ctx.db.order.aggregate({ _sum: { totalAmount: true }, where: { status: "DELIVERED" } }),
    ]);
    return { total, pending, processing, delivered, revenue: revenue._sum.totalAmount };
  }),
});
