import type {
  CallHandler,
  ExecutionContext,
  NestInterceptor,
} from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { map } from 'rxjs';

// POS uses both raw SQL rows and mapped receipt fields. Neither representation
// should reveal costs, component snapshots or approval notes on a staff device.
const privateFields = new Set([
  'costMinor',
  'cost_minor',
  'manual_cost_minor',
  'manualCostMinor',
  'wasted_cost_minor',
  'wastedCostMinor',
  'cost_amount_minor',
  'costAmountMinor',
  'unit_cost_minor',
  'unitCostMinor',
  'recipe_snapshot',
  'recipeSnapshot',
  'approvalReason',
  'approval_reason',
]);

export function staffReceipt(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(staffReceipt);
  if (!value || typeof value !== 'object' || value instanceof Date)
    return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !privateFields.has(key))
      .map(([key, item]) => [key, staffReceipt(item)]),
  );
}

@Injectable()
export class PosVisibilityInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const { user } = context
      .switchToHttp()
      .getRequest<{ user: { actorType?: string } }>();
    return user.actorType === 'staff'
      ? next.handle().pipe(map(staffReceipt))
      : next.handle();
  }
}
