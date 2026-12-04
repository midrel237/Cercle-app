import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TransactionsModule } from '../transactions/transactions.module';
import { LoansModule } from '../loans/loans.module';
import { GroupsModule } from '../groups/groups.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PaymentConfirmationService } from './payment-confirmation.service';
import { CinetPayAggregator } from './cinetpay.aggregator';

@Module({
  imports: [ConfigModule, TransactionsModule, LoansModule, GroupsModule, NotificationsModule],
  controllers: [PaymentsController],
  providers: [
    PaymentsService,
    PaymentConfirmationService,
    { provide: 'MOBILE_MONEY_AGGREGATOR', useClass: CinetPayAggregator },
  ],
  exports: [PaymentsService],
})
export class PaymentsModule {}
