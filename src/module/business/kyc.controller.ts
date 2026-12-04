import { Controller, Get, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type { AuthUser } from '../../auth/strategies/jwt.strategy';
import { BusinessService } from './business.service';

@Controller('kyc')
@UseGuards(JwtAuthGuard)
export class KycController {
  constructor(private readonly businessService: BusinessService) {}

  /**
   * GET /kyc/profile
   *
   * Returns the authenticated user's KYC profile (creating it lazily on first access).
   */
  @Get('profile')
  findMyProfile(@CurrentUser() user: AuthUser) {
    return this.businessService.findProfile(user.id);
  }
}
