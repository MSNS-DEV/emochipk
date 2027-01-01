/**
 * WhatsApp utility-template mapping (Phase 1).
 *
 * Template names must match templates approved in Meta Business Manager.
 * Each can be overridden by env (WHATSAPP_TEMPLATE_<EVENT>) so a renamed
 * approved template needs no code change. Body parameters are positional
 * ({{1}}, {{2}}, ...) in the order built here — keep the approved template
 * copy in sync with these builders (see docs/phase1-security-whatsapp-safepay.md).
 */
export const NOTIFICATION_EVENTS = [
  "order_confirmed",
  "cod_verification",
  "payment_confirmed",
  "order_shipped",
  "out_for_delivery",
  "delivered",
  "return_update",
  "admin_new_order",
] as const;

export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export interface OrderNotificationContext {
  orderNumber: string;
  customerName?: string | null;
  totalAmountPKR?: number | null;
  courierService?: string | null;
  awbNumber?: string | null;
  trackingNumber?: string | null;
  paymentMethod?: string | null;
  city?: string | null;
}

const DEFAULT_TEMPLATE_NAMES: Record<NotificationEvent, string> = {
  order_confirmed: "order_confirmed",
  cod_verification: "cod_verification",
  payment_confirmed: "payment_confirmed",
  order_shipped: "order_shipped",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  return_update: "return_update",
  admin_new_order: "admin_new_order",
};

export function templateNameForEvent(
  event: NotificationEvent,
  env: Record<string, string | undefined> = process.env
): string {
  return (
    env[`WHATSAPP_TEMPLATE_${event.toUpperCase()}`]?.trim() ||
    DEFAULT_TEMPLATE_NAMES[event]
  );
}

function pkr(amount?: number | null): string {
  return amount == null ? "" : `PKR ${Math.round(amount).toLocaleString("en-PK")}`;
}

/** Positional body parameters for the event's template. */
export function templateParamsForEvent(
  event: NotificationEvent,
  ctx: OrderNotificationContext
): string[] {
  const name = ctx.customerName?.trim() || "Customer";
  const track = ctx.trackingNumber || ctx.awbNumber || "";
  switch (event) {
    case "order_confirmed":
      return [name, ctx.orderNumber, pkr(ctx.totalAmountPKR)];
    case "cod_verification":
      return [name, ctx.orderNumber, pkr(ctx.totalAmountPKR)];
    case "payment_confirmed":
      return [name, ctx.orderNumber, pkr(ctx.totalAmountPKR)];
    case "order_shipped":
      return [name, ctx.orderNumber, ctx.courierService ?? "", track];
    case "out_for_delivery":
      return [name, ctx.orderNumber, pkr(ctx.totalAmountPKR)];
    case "delivered":
      return [name, ctx.orderNumber];
    case "return_update":
      return [name, ctx.orderNumber];
    case "admin_new_order":
      return [
        ctx.orderNumber,
        pkr(ctx.totalAmountPKR),
        ctx.paymentMethod ?? "",
        ctx.city ?? "",
      ];
  }
}

/** Map an order status transition to a customer notification event, if any. */
export function eventForOrderStatus(status: string): NotificationEvent | null {
  switch (status) {
    case "SHIPPED":
      return "order_shipped";
    case "OUT_FOR_DELIVERY":
      return "out_for_delivery";
    case "DELIVERED":
      return "delivered";
    case "RETURNED":
    case "RTO":
      return "return_update";
    default:
      return null;
  }
}
