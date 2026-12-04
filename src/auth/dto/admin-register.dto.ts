import {
  IsEmail,
  IsInt,
  IsOptional,
  IsPhoneNumber,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { NormalizeEmail } from '../../common/utils/email.util';

/**
 * AdminRegisterDto — fields required for admin account creation.
 *
 * Admins provide phone, email (required), password, and name.
 * No dateOfBirth or transactionPin — those are user-only fields.
 */
export class AdminRegisterDto {
  @IsPhoneNumber('CM')
  phone: string;

  @NormalizeEmail()
  @IsEmail()
  email: string;

  /**
   * Must contain at least one lowercase letter, one uppercase letter,
   * and one digit. Minimum 8 characters.
   */
  @IsString()
  @MinLength(8)
  @Matches(/(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/, {
    message:
      'password must contain at least one lowercase letter, one uppercase letter, and one digit',
  })
  password: string;

  @IsString()
  @MinLength(2)
  @MaxLength(50)
  firstName: string;

  @IsString()
  @MinLength(2)
  @MaxLength(50)
  lastName: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  department?: string;

  /** Only settable by an authenticated admin (endpoint is admin-guarded). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  permissionsLevel?: number;
}
