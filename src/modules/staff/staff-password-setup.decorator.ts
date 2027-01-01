import { SetMetadata } from '@nestjs/common';

export const STAFF_PASSWORD_SETUP_ALLOWED = Symbol(
  'staff-password-setup-allowed',
);

/** Allow only the current password setup and session revocation actions. */
export const AllowStaffPasswordSetup = () =>
  SetMetadata(STAFF_PASSWORD_SETUP_ALLOWED, true);
