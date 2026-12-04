import { IsString, Length } from 'class-validator';

export class CreatePinDto {
  @IsString()
  @Length(4, 6)
  pin!: string;
}
