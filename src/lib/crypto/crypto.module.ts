import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EncryptionService } from './encryption.service';

/**
 * CryptoModule — global module exposing EncryptionService (SEC-04).
 *
 * Imported once in AppModule so any feature module can inject
 * EncryptionService without re-importing.
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [EncryptionService],
  exports: [EncryptionService],
})
export class CryptoModule {}
