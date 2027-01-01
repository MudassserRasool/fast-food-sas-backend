export function orderView(order: Record<string, unknown>) {
  return {
    id: order.id,
    shopId: order.shop_id,
    orderNumber: order.order_number,
    customerId: order.customer_id,
    customerName: order.customer_name,
    customerPhone: order.customer_phone,
    address: order.address,
    notes: order.notes,
    paymentMethod: order.payment_method,
    paymentStatus: order.payment_status,
    status: order.status,
    rejectionReason: order.rejection_reason,
    subtotalMinor: Number(order.subtotal_minor),
    totalMinor: Number(order.total_minor),
    estimatedMinutesAuto: Number(order.estimated_minutes_auto),
    estimatedMinutesEffective: Number(order.estimated_minutes_effective),
    estimatedOverridden: order.estimated_overridden,
    revision: Number(order.revision),
    acceptedAt: order.accepted_at,
    completedAt: order.completed_at,
    rejectedAt: order.rejected_at,
    createdAt: order.created_at,
    updatedAt: order.updated_at,
  };
}

export function orderPage(
  result: { data: Record<string, unknown>[]; total: number },
  page: number,
  limit: number,
) {
  return {
    data: result.data.map(orderView),
    meta: { page, limit, total: result.total },
  };
}
