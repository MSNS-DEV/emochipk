'use client';

import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import type { Cart, CartItem } from './types';
import { api } from './trpc';
import { evaluateCoupon } from './coupons';

interface CartContextType {
  cart: Cart;
  itemCount: number;
  isLoading: boolean;
  addToCart: (variantId: string, productData: { name: string; price: number; image?: string; slug?: string; description?: string; color?: string; size?: string; sku?: string }, quantity?: number) => void;
  removeFromCart: (itemId: string) => void;
  updateQuantity: (itemId: string, quantity: number) => void;
  clearCart: () => void;
  applyCoupon: (code: string) => Promise<{ success: boolean; error?: string }>;
  removeCoupon: () => void;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

const SHIPPING_THRESHOLD = 5000;
const SHIPPING_COST = 250;

function createEmptyCart(): Cart {
  return {
    id: `cart-${Date.now()}`, items: [], subtotal: 0, discountAmount: 0,
    shippingAmount: 0, taxAmount: 0, total: 0, createdAt: new Date(), updatedAt: new Date(),
  };
}

type CouponRuleFields = Pick<
  Cart,
  'couponCode' | 'couponDiscountType' | 'couponDiscountValue' | 'couponMaxDiscountCap' | 'couponMinSubtotal'
>;

/** Re-prices the coupon from its server-issued rule whenever the cart changes. */
function calculateTotals(items: CartItem[], coupon?: CouponRuleFields): Partial<Cart> {
  const subtotal = items.reduce((s, i) => s + i.totalPrice, 0);
  let discountAmount = 0;
  if (coupon?.couponCode && coupon.couponDiscountType && coupon.couponDiscountValue) {
    const result = evaluateCoupon(
      {
        code: coupon.couponCode,
        discountType: coupon.couponDiscountType,
        discountValue: coupon.couponDiscountValue,
        maxDiscountCap: coupon.couponMaxDiscountCap ?? null,
        minSubtotal: coupon.couponMinSubtotal ?? null,
        isActive: true,
        usedCount: 0,
      },
      subtotal
    );
    discountAmount = result.valid ? result.discountAmount : 0;
  }
  const shippingAmount = items.length === 0 || subtotal >= SHIPPING_THRESHOLD ? 0 : SHIPPING_COST;
  const total = Math.max(0, subtotal - discountAmount + shippingAmount);
  return { subtotal, discountAmount, shippingAmount, taxAmount: 0, total };
}

function couponFields(cart: Cart): CouponRuleFields {
  return {
    couponCode: cart.couponCode,
    couponDiscountType: cart.couponDiscountType,
    couponDiscountValue: cart.couponDiscountValue,
    couponMaxDiscountCap: cart.couponMaxDiscountCap,
    couponMinSubtotal: cart.couponMinSubtotal,
  };
}

/**
 * LocalStorage-backed cart for guest users.
 * Authenticated users should call api.cart.mergeGuestCart to sync on login.
 */
export function CartProvider({ children }: { children: ReactNode }) {
  const [cart, setCart] = useState<Cart>(createEmptyCart);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const stored = localStorage.getItem('mochi_cart');
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as Cart;
        // Drop legacy stored coupons that carry no server-issued rule.
        const restored = parsed.couponDiscountType ? parsed : { ...parsed, couponCode: undefined };
        setCart({ ...restored, ...calculateTotals(restored.items, couponFields(restored)) });
      } catch {
        localStorage.removeItem('mochi_cart');
      }
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    if (!isLoading) localStorage.setItem('mochi_cart', JSON.stringify(cart));
  }, [cart, isLoading]);

  const addToCart = useCallback((variantId: string, productData: { name: string; price: number; image?: string; slug?: string; description?: string; color?: string; size?: string; sku?: string }, quantity = 1) => {
    setCart((prev) => {
      const idx = prev.items.findIndex((i) => i.variantId === variantId);
      let items: CartItem[];
      if (idx > -1) {
        items = prev.items.map((item, i) => i === idx ? {
          ...item, quantity: item.quantity + quantity,
          totalPrice: item.unitPrice * (item.quantity + quantity),
        } : item);
      } else {
        const newItem: CartItem = {
          id: `item-${Date.now()}`, cartId: prev.id, variantId,
          variant: {
            id: variantId,
            name: productData.name,
            image: productData.image,
            product: {
              name: productData.name,
              slug: productData.slug,
              description: productData.description,
              images: productData.image ? [{ url: productData.image }] : [],
            },
            color: productData.color,
            size: productData.size,
            sizeUK: productData.size,
            sku: productData.sku,
          },
          quantity, unitPrice: productData.price, totalPrice: productData.price * quantity,
        };
        items = [...prev.items, newItem];
      }
      return { ...prev, items, ...calculateTotals(items, couponFields(prev)), updatedAt: new Date() };
    });
  }, []);

  const removeFromCart = useCallback((itemId: string) => {
    setCart((prev) => {
      const items = prev.items.filter((i) => i.id !== itemId);
      return { ...prev, items, ...calculateTotals(items, couponFields(prev)), updatedAt: new Date() };
    });
  }, []);

  const updateQuantity = useCallback((itemId: string, quantity: number) => {
    if (quantity < 1) return;
    setCart((prev) => {
      const items = prev.items.map((i) => i.id === itemId ? { ...i, quantity, totalPrice: i.unitPrice * quantity } : i);
      return { ...prev, items, ...calculateTotals(items, couponFields(prev)), updatedAt: new Date() };
    });
  }, []);

  const clearCart = useCallback(() => {
    setCart(createEmptyCart());
    localStorage.removeItem('mochi_cart');
  }, []);

  const validateCoupon = api.coupon.validate.useMutation();

  const applyCoupon = useCallback(async (code: string): Promise<{ success: boolean; error?: string }> => {
    const items = cart.items
      .filter((i) => i.variantId && !i.variantId.startsWith('item-'))
      .map((i) => ({ variantId: i.variantId, quantity: i.quantity }));
    if (items.length === 0) return { success: false, error: 'Your cart is empty' };
    try {
      const result = await validateCoupon.mutateAsync({ code, items });
      setCart((prev) => {
        const rule: CouponRuleFields = {
          couponCode: result.code,
          couponDiscountType: result.discountType,
          couponDiscountValue: result.discountValue,
          couponMaxDiscountCap: result.maxDiscountCap,
          couponMinSubtotal: result.minSubtotal,
        };
        return { ...prev, ...rule, ...calculateTotals(prev.items, rule), updatedAt: new Date() };
      });
      return { success: true };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Invalid coupon code' };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.items]);

  const removeCoupon = useCallback(() => {
    setCart((prev) => ({
      ...prev,
      couponCode: undefined,
      couponDiscountType: undefined,
      couponDiscountValue: undefined,
      couponMaxDiscountCap: undefined,
      couponMinSubtotal: undefined,
      ...calculateTotals(prev.items),
      updatedAt: new Date(),
    }));
  }, []);

  const itemCount = cart.items.reduce((s, i) => s + i.quantity, 0);

  return (
    <CartContext.Provider value={{ cart, itemCount, isLoading, addToCart, removeFromCart, updateQuantity, clearCart, applyCoupon, removeCoupon }}>
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used within CartProvider');
  return ctx;
}
