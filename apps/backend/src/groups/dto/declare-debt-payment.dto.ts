import { IsInt, IsOptional, IsPositive } from 'class-validator';

/** Paiement de dette déclaré par le membre — défaut : toute la dette. */
export class DeclareDebtPaymentDto {
  @IsInt()
  @IsPositive()
  @IsOptional()
  amount?: number;
}
