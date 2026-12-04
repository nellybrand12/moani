import { Exclude } from 'class-transformer';
import type {
  IdDocumentType,
  KycProfile,
  KycStatus,
} from '../../../../generated/prisma/client';

/**
 * KycProfileEntity — safe public representation of a KycProfile.
 *
 * Excludes `idDocumentNumber` from non-admin API responses (SEC-04).
 */
export class KycProfileEntity {
  id: string;
  userId: string;
  idDocumentType: IdDocumentType | null;
  idDocumentUrl: string | null;
  kycStatus: KycStatus;
  kycSubmittedAt: Date | null;
  kycVerifiedAt: Date | null;
  verifiedByAdminId: string | null;

  @Exclude()
  idDocumentNumber: string | null;

  constructor(partial: Partial<KycProfile>) {
    Object.assign(this, partial);
  }
}
