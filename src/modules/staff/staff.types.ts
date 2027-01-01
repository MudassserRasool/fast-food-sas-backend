import type { StaffPermission } from './staff.constants';

export interface StaffSessionIdentity {
  actorType: 'staff';
  actorId: string;
  staffId: string;
  shopId: string;
  sessionId: string;
  displayName: string;
  permissions: StaffPermission[];
  roleKeys: string[];
  mustChangePassword: boolean;
}

export interface StaffAccountSummary {
  id: string;
  shopId: string;
  username: string;
  displayName: string;
  status: 'active' | 'disabled';
  mustChangePassword: boolean;
  locationExempt: boolean;
  roleIds: string[];
  roleNames: string[];
  permissions: StaffPermission[];
  permissionOverrides: Array<{
    permission: StaffPermission;
    effect: 'allow' | 'deny';
  }>;
  schedule: {
    scheduleType: 'fixed' | 'monthly_target' | 'flexible';
    monthlyTargetMinutes: number;
    dailyFallbackMinutes: number;
    startMinute: number | null;
    endMinute: number | null;
    workDays: number[];
    breakRules: Array<{
      key: string;
      name: string;
      paid: boolean;
      limitMinutes: number;
      excessPolicy: 'deduct' | 'warn' | 'review';
    }>;
  } | null;
}
