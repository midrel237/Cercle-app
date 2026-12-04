import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/** Confirmation par le caissier du versement de la cagnotte au bénéficiaire. */
export class ConfirmPayoutDto {
  @IsOptional()
  @IsIn(['MTN_MOMO', 'ORANGE_MONEY'])
  provider?: 'MTN_MOMO' | 'ORANGE_MONEY';

  /** Référence du transfert Mobile Money fournie par l'opérateur, si connue. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  reference?: string;
}
