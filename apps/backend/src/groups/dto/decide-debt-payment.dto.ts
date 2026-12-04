import { IsBoolean } from 'class-validator';

/** Décision du caissier sur un paiement de dette déclaré. */
export class DecideDebtPaymentDto {
  @IsBoolean()
  received!: boolean;
}
