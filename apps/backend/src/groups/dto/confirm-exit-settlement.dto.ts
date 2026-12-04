import { IsIn } from 'class-validator';

/** SETTLEMENT : règlement reçu d'un partant ; REFUND : remboursement versé à un partant. */
export class ConfirmExitSettlementDto {
  @IsIn(['SETTLEMENT', 'REFUND'])
  direction!: 'SETTLEMENT' | 'REFUND';
}
