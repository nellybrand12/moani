import { Exclude } from 'class-transformer';
import type {
  Business,
  BusinessTier,
  BusinessType,
  OperationalStatus,
  VerificationStatus,
} from '../../../../generated/prisma/client';

/**
 * BusinessEntity — safe public representation of a Business row.
 *
 * Excludes `taxId` from non-admin API responses (SEC-04).
 */
export class BusinessEntity {
  id: string;
  ownerId: string;
  businessName: string;
  businessType: BusinessType;
  businessEmail: string | null;
  businessPhone: string | null;
  address: string;
  city: string;
  tier: BusinessTier;
  registrationNumber: string | null;
  registrationDocumentUrl: string | null;
  verificationStatus: VerificationStatus;
  operationalStatus: OperationalStatus;
  verifiedAt: Date | null;
  verifiedByAdminId: string | null;
  createdAt: Date;

  @Exclude()
  taxId: string | null;

  constructor(partial: Partial<Business>) {
    Object.assign(this, partial);
  }
}
