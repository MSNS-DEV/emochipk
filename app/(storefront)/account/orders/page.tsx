"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import Image from "next/image"
import Link from "next/link"
import { useAuth } from "@/lib/auth-context"
import { api } from "@/lib/trpc"
import { formatPrice } from "@/lib/utils/catalog"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Package, ChevronRight, ArrowLeft, Loader2 } from "lucide-react"

const statusColors: Record<string, string> = {
  PENDING: "bg-yellow-100 text-yellow-800",
  PENDING_VERIFICATION: "bg-orange-100 text-orange-800",
  VERIFIED: "bg-blue-100 text-blue-800",
  PROCESSING: "bg-purple-100 text-purple-800",
  PACKED: "bg-indigo-100 text-indigo-800",
  SHIPPED: "bg-cyan-100 text-cyan-800",
  OUT_FOR_DELIVERY: "bg-cyan-100 text-cyan-800",
  DELIVERED: "bg-green-100 text-green-800",
  CANCELLED: "bg-red-100 text-red-800",
  CANCELLED_VERIFICATION_FAILED: "bg-red-100 text-red-800",
  RTO: "bg-gray-100 text-gray-800",
  RETURNED: "bg-gray-100 text-gray-800",
}

const PAGE_SIZE = 10

export default function OrdersPage() {
  const router = useRouter()
  const { isAuthenticated, isLoading: authLoading } = useAuth()
  const [page, setPage] = useState(1)

  useEffect(() => {
    if (!authLoading && !isAuthenticated) router.push("/login?redirect=/account/orders")
  }, [authLoading, isAuthenticated, router])

  const { data, isLoading, isError, refetch } = api.order.getMyOrders.useQuery(
    { page, pageSize: PAGE_SIZE },
    { enabled: isAuthenticated }
  )

  const orders = data?.items ?? []

  return (
    <div className="min-h-screen bg-muted/30">
      <div className="container py-8">
        <div className="mb-8">
          <Link href="/account" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground mb-4">
            <ArrowLeft className="h-4 w-4" />
            Back to Account
          </Link>
          <h1 className="text-3xl font-serif font-bold">My Orders</h1>
          <p className="text-muted-foreground mt-1">Track and manage your orders</p>
        </div>

        {authLoading || isLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : isError ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-16">
              <Package className="h-16 w-16 text-muted-foreground/50 mb-4" />
              <h2 className="text-xl font-medium mb-2">Couldn&apos;t load your orders</h2>
              <p className="text-muted-foreground mb-6">Please try again in a moment.</p>
              <Button variant="outline" onClick={() => refetch()}>Retry</Button>
            </CardContent>
          </Card>
        ) : orders.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-16">
              <Package className="h-16 w-16 text-muted-foreground/50 mb-4" />
              <h2 className="text-xl font-medium mb-2">No orders yet</h2>
              <p className="text-muted-foreground mb-6">Start shopping to see your orders here</p>
              <Button asChild>
                <Link href="/shop">Browse Collection</Link>
              </Button>
            </CardContent>
          </Card>
        ) : (
          <>
            <div className="space-y-4">
              {orders.map((order) => (
                <Card key={order.id} className="overflow-hidden">
                  <CardHeader className="bg-muted/50 py-4">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                      <div>
                        <p className="text-sm font-medium">Order #{order.orderNumber}</p>
                        <p className="text-sm text-muted-foreground">
                          Placed on {new Date(order.createdAt).toLocaleDateString("en-PK", {
                            year: "numeric", month: "long", day: "numeric",
                          })}
                          {" · "}{order.paymentMethod.replace(/_/g, " ")}
                          {order.couponCode ? ` · Coupon ${order.couponCode}` : ""}
                        </p>
                      </div>
                      <Badge className={statusColors[order.status] ?? "bg-gray-100 text-gray-800"}>
                        {order.status.replace(/_/g, " ")}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="py-4">
                    <div className="space-y-4">
                      {order.items.map((item) => {
                        const image = item.variant.product.images[0]?.url
                        return (
                          <div key={item.id} className="flex items-center gap-4">
                            <div className="relative h-16 w-16 shrink-0 overflow-hidden bg-muted rounded-lg flex items-center justify-center">
                              {image ? (
                                <Image src={image} alt={item.variant.product.name} fill className="object-cover" sizes="64px" />
                              ) : (
                                <Package className="h-8 w-8 text-muted-foreground/50" />
                              )}
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-medium truncate">{item.variant.product.name}</p>
                              <p className="text-sm text-muted-foreground">
                                {item.variant.color} · Size UK {item.variant.sizeUK} · Qty: {item.quantity}
                              </p>
                            </div>
                            <p className="font-medium">{formatPrice(Number(item.subtotal))}</p>
                          </div>
                        )
                      })}
                    </div>
                    <div className="flex items-center justify-between mt-6 pt-4 border-t">
                      <div>
                        <p className="text-sm text-muted-foreground">Total</p>
                        <p className="text-xl font-bold">{formatPrice(Number(order.totalAmount))}</p>
                      </div>
                      <Button variant="outline" size="sm" className="gap-2" asChild>
                        <Link href={`/account/orders/${order.id}`}>
                          View Details
                          <ChevronRight className="h-4 w-4" />
                        </Link>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>

            {(data?.totalPages ?? 1) > 1 && (
              <div className="flex items-center justify-center gap-4 mt-8">
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </Button>
                <span className="text-sm text-muted-foreground">
                  Page {page} of {data?.totalPages}
                </span>
                <Button
                  variant="outline" size="sm"
                  disabled={page >= (data?.totalPages ?? 1)}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
