import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsPhoneNumber,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { BusinessType } from '../../../../generated/prisma/client';
import { NormalizeEmail } from '../../../common/utils/email.util';

/**
 * AddBusinessDto — Tier 1 fields only.
 *
 * No registrationNumber, registrationDocumentUrl, or taxId — those
 * are Tier 2 fields added later via a separate upgrade endpoint.
 */
export class AddBusinessDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  businessName: string;

  @IsEnum(BusinessType)
  businessType: BusinessType;

  @IsString()
  @MinLength(2)
  @MaxLength(500)
  address: string;

  @IsString()
  @MinLength(2)
  @MaxLength(100)
  city: string;

  @IsOptional()
  @NormalizeEmail()
  @IsEmail()
  businessEmail?: string;

  @IsOptional()
  @IsPhoneNumber('CM')
  businessPhone?: string;
}
