import { IsBoolean } from 'class-validator';

/** Décision du caissier : paiement reçu / versement fait (true) ou rejet. */
export class DecidePaymentDto {
  @IsBoolean()
  done!: boolean;
}
