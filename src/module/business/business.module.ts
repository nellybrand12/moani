import { Module } from '@nestjs/common';
import { KycVerifiedGuard } from '../../common/guards/kyc-verified.guard';
import { BusinessController } from './business.controller';
import { BusinessService } from './business.service';
import { KycController } from './kyc.controller';

@Module({
  controllers: [BusinessController, KycController],
  providers: [BusinessService, KycVerifiedGuard],
  exports: [BusinessService],
})
export class BusinessModule {}
