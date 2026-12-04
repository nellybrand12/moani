import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { KycVerifiedGuard } from '../../common/guards/kyc-verified.guard';
import type { AuthUser } from '../../auth/strategies/jwt.strategy';
import { BusinessService } from './business.service';
import { AddBusinessDto } from './dto/add-business.dto';

@Controller('businesses')
@UseGuards(JwtAuthGuard)
export class BusinessController {
  constructor(private readonly businessService: BusinessService) {}

  /**
   * POST /businesses
   *
   * Adds a new business for the authenticated user.
   * Requires KYC to be VERIFIED — returns 403 otherwise.
   */
  @Post()
  @UseGuards(KycVerifiedGuard)
  addBusiness(@CurrentUser() user: AuthUser, @Body() dto: AddBusinessDto) {
    return this.businessService.addBusiness(user.id, dto);
  }

  /**
   * GET /businesses
   *
   * Lists all businesses owned by the authenticated user.
   */
  @Get()
  findMyBusinesses(@CurrentUser() user: AuthUser) {
    return this.businessService.findBusinessesByOwner(user.id);
  }
}
